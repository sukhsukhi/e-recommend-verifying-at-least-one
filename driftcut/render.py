"""Render an edit plan with ffmpeg."""
from __future__ import annotations

import shutil
import subprocess
import tempfile
from pathlib import Path

from .media import ClipInfo, run
from .music import snap_cuts

RES = {"16:9": (1920, 1080), "9:16": (1080, 1920), "1:1": (1080, 1080), "4:5": (1080, 1350)}

GRADE_FILTERS = {
    "none": "",
    "punchy": "eq=contrast=1.12:saturation=1.35:gamma=0.97,unsharp=5:5:0.6",
    "cinematic": "eq=contrast=1.08:saturation=0.9,"
                 "colorbalance=rs=-0.05:bs=0.08:rh=0.08:bh=-0.06,vignette=PI/5",
    "neon_night": "eq=contrast=1.15:saturation=1.5:brightness=0.02,"
                  "colorbalance=bs=0.15:rs=-0.05:rh=0.12:bh=0.1,vignette=PI/4",
    "black_white": "hue=s=0,eq=contrast=1.25:gamma=0.95,vignette=PI/5",
    # neutralises warm/pink casts from hall lighting, then adds contrast + livery pop without going dark
    "neutral_pop": "colortemperature=temperature=7000:mix=0.6,eq=contrast=1.12:saturation=1.04:gamma=0.98,"
                   "vibrance=intensity=0.30,curves=all='0/0 0.25/0.22 0.75/0.79 1/1',unsharp=5:5:0.5",
    "clean": "eq=contrast=1.07:saturation=1.1:gamma=1.02:brightness=0.01,"
             "colorbalance=rs=0.02:bs=-0.02:rh=0.03:bh=-0.02,unsharp=5:5:0.4",
    "natural": "eq=saturation=1.06:contrast=1.03,unsharp=5:5:0.5",
    "gritty": "eq=contrast=1.14:saturation=0.92:gamma=0.96,colorbalance=rs=0.03:bs=-0.03:rh=0.04:bh=-0.04,"
              "unsharp=5:5:0.8,noise=alls=7:allf=t,vignette=PI/4.5",
    "vintage": "curves=preset=vintage,noise=alls=8:allf=t,vignette=PI/4",
}

HDR_TO_SDR = ("zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,"
              "zscale=t=bt709:m=bt709:r=tv,format=yuv420p")

FONT_CANDIDATES = [
    "/usr/share/fonts/opentype/inter/Inter-Black.otf",
    "/usr/share/fonts/opentype/inter/Inter-Bold.otf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/System/Library/Fonts/Supplemental/Impact.ttf",
    "/Library/Fonts/Arial Bold.ttf",
    "C:/Windows/Fonts/impact.ttf",
    "C:/Windows/Fonts/arialbd.ttf",
]


def find_font() -> str | None:
    for f in FONT_CANDIDATES:
        if Path(f).exists():
            return f
    try:
        out = subprocess.run(["fc-match", "-f", "%{file}", "sans:bold"], capture_output=True, text=True).stdout
        return out or None
    except FileNotFoundError:
        return None


def beat_sync(plan: dict, clips: dict[str, ClipInfo], beats: list[float], music_start: float) -> None:
    """Adjust segment lengths so every cut lands on a beat of the music."""
    segs = plan["segments"]
    durs = [(s["end"] - s["start"]) / s["speed"] for s in segs]
    new = snap_cuts(durs, [b - music_start for b in beats if b >= music_start])
    for s, d in zip(segs, new):
        src_len = d * s["speed"]
        clip_dur = clips[s["clip"]].duration - 0.05
        centre = (s["start"] + s["end"]) / 2
        start = min(max(centre - src_len / 2, 0.0), max(clip_dur - src_len, 0.0))
        s["start"], s["end"] = round(start, 3), round(min(start + src_len, clip_dur), 3)


def _lerp_expr(keys: list[tuple[float, float]], tvar: str) -> str:
    """Piecewise-linear ffmpeg expression through (time, value) keyframes."""
    keys = sorted(keys)
    expr = f"{keys[-1][1]:.4f}"
    for (t0, v0), (t1, v1) in reversed(list(zip(keys, keys[1:]))):
        seg = f"({v0:.4f}+({v1 - v0:.4f})*(({tvar})-{t0:.3f})/{max(t1 - t0, 1e-3):.3f})"
        expr = f"if(lt({tvar},{t1:.3f}),{seg},{expr})"
    return f"if(lt({tvar},{keys[0][0]:.3f}),{keys[0][1]:.4f},{expr})"


def track_filter(seg: dict, W: int, H: int, fps: float, src_w: int | None = None, src_h: int | None = None) -> str:
    """Smooth follow-zoom: seg['track'] = [[src_time, cx, cy, zoom], ...] (cx, cy as 0-1 of the source frame).

    zoompan always maps iw/zoom x ih/zoom onto the output, so a source with a different shape (e.g. 3:4 into
    9:16) is first padded to the output shape; zoom 1 = the largest output-shaped window that fits inside the
    real picture, and the window is always kept inside the real picture (no black bars, no stretching)."""
    k = seg["track"]
    w = src_w or W
    h = src_h or H
    A = W / H
    if w / h > A:  # wider than the output: pad top/bottom
        pw, ph = w, int(round(w / A / 2) * 2)
        zb = ph / h
    else:          # taller/narrower: pad left/right
        pw, ph = int(round(h * A / 2) * 2), h
        zb = pw / w
    px, py = (pw - w) / 2, (ph - h) / 2
    T = f"({seg['start']:.3f}+it*{seg['speed']})"
    zr = _lerp_expr([(a[0], max(a[3], 1.003)) for a in k], T)  # hair above 1: rounding can't expose padding
    cx = _lerp_expr([(a[0], a[1]) for a in k], T)
    cy = _lerp_expr([(a[0], a[2]) for a in k], T)
    z = f"{zb:.5f}*({zr})"
    # max(lo, min(v, hi)) rather than clip(): clip() misbehaves when lo and hi meet at zoom 1
    x = f"max({px:.2f},min({px:.2f}+({cx})*{w}-iw/zoom/2,{px + w:.2f}-iw/zoom))"
    y = f"max({py:.2f},min({py:.2f}+({cy})*{h}-ih/zoom/2,{py + h:.2f}-ih/zoom))"
    pad = f"pad={pw}:{ph}:{px:.0f}:{py:.0f}," if (pw, ph) != (w, h) else ""
    return f"{pad}zoompan=z='{z}':x='{x}':y='{y}':d=1:s={W}x{H}:fps={fps}"


def _atempo(speed: float) -> str:
    parts, s = [], speed
    while s < 0.5:
        parts.append("atempo=0.5"); s /= 0.5
    while s > 2.0:
        parts.append("atempo=2.0"); s /= 2.0
    parts.append(f"atempo={s:.4f}")
    return ",".join(parts)


def _escape_path(p: str) -> str:
    return p.replace("\\", "/").replace(":", "\\:").replace("'", "\\'")


def render_segment(seg: dict, clip: ClipInfo, out: Path, plan: dict, fps: int, workdir: Path,
                   title: str = "", font: str | None = None, smooth_slowmo: bool = False) -> float:
    W, H = RES[plan["aspect"]]
    src_len = seg["end"] - seg["start"]
    out_len = src_len / seg["speed"]
    vf = []
    if clip.hdr:  # iPhone HDR (HLG) -> normal SDR colours, otherwise it looks washed out / dark on Instagram
        vf.append(HDR_TO_SDR)
    vf.append(f"setpts=PTS/{seg['speed']}")
    # slow-mo from <50fps footage would stutter: interpolate in-between frames (done after downscaling, below)
    interp = seg["speed"] < 0.95 and (smooth_slowmo or clip.fps * seg["speed"] < fps - 1)
    if not interp:
        vf.append(f"fps={fps}")
    if seg.get("track"):  # keep the frame timing it receives (slow-mo frames are interpolated further down)
        vf.append(track_filter(seg, W, H, clip.fps * seg["speed"] if interp else fps, clip.width, clip.height))
    effect = seg["effect"]
    if seg.get("zoom", 1) > 1.01:  # punch in on the car (4K sources can zoom ~2x and stay full-HD sharp)
        z = float(seg["zoom"])
        fx, fy = seg.get("focus", (0.5, 0.5))
        vf.append(f"crop=iw/{z:.3f}:ih/{z:.3f}:(iw-iw/{z:.3f})*{fx:.3f}:(ih-ih/{z:.3f})*{fy:.3f}")
    if seg.get("trim_top"):  # cut feet/spectators off the top edge; scaling below refills the frame
        f = float(seg["trim_top"])
        vf.append(f"crop=iw:ih*{1 - f:.3f}:0:ih*{f:.3f}")
    zoom = {"zoom_punch": 1.18, "shake": 1.08}.get(effect, 1.0)
    vf.append(f"scale={int(W * zoom)}:{int(H * zoom)}:force_original_aspect_ratio=increase:flags=lanczos")
    if effect == "shake":
        amp = int(W * 0.02)
        vf.append(f"crop={W}:{H}:(iw-{W})/2+{amp}*sin(t*55)*exp(-4*t):(ih-{H})/2+{amp}*cos(t*47)*exp(-4*t)")
    else:
        vf.append(f"crop={W}:{H}")
    if interp:
        vf.append(f"minterpolate=fps={fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1")
    grade = GRADE_FILTERS.get(plan["grade"], "")
    if grade:
        vf.append(grade)
    if effect == "flash":
        vf.append("fade=t=in:st=0:d=0.25:color=white")
    if title and font:
        tf = workdir / f"{out.stem}_text.txt"
        tf.write_text(title, encoding="utf-8")
        size = int(min(W, H) * 0.1)
        fade_in, fade_out = 0.3, max(out_len - 0.4, 0.4)
        alpha = f"if(lt(t,{fade_in}),t/{fade_in},if(gt(t,{fade_out}),max(0,1-(t-{fade_out})/0.3),1))"
        vf.append(
            f"drawtext=fontfile='{_escape_path(font)}':textfile='{_escape_path(str(tf))}':"
            f"fontsize={size}:fontcolor=white:borderw={max(2, size // 14)}:bordercolor=black@0.85:"
            f"x=(w-text_w)/2:y=h*0.72-text_h/2:alpha='{alpha}'")
    vf.append("format=yuv420p")

    vol = plan["original_audio_volume"]
    fade = min(0.03, out_len / 4)
    af = f"{_atempo(seg['speed'])},volume={vol},afade=t=in:d={fade},afade=t=out:st={max(out_len - fade, 0)}:d={fade}," \
         f"aresample=48000,aformat=channel_layouts=stereo"

    cmd = ["ffmpeg", "-y", "-v", "error", "-ss", f"{seg['start']:.3f}", "-t", f"{src_len:.3f}", "-i", clip.path]
    if clip.has_audio and not plan.get("mute"):
        filt = ["-filter_complex", f"[0:v]{','.join(vf)}[v];[0:a]{af}[a]", "-map", "[v]", "-map", "[a]"]
    else:
        cmd += ["-f", "lavfi", "-t", f"{src_len:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
        filt = ["-filter_complex", f"[0:v]{','.join(vf)}[v];[1:a]{af}[a]", "-map", "[v]", "-map", "[a]"]
    cmd += filt + ["-t", f"{out_len:.3f}", "-r", str(fps), "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
                   "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-video_track_timescale", "90000", str(out)]
    run(cmd)
    return out_len


def render(plan: dict, clips: dict[str, ClipInfo], output: Path, music: str | None = None,
           music_start: float = 0.0, fps: int | None = None, smooth_slowmo: bool = False,
           keep_temp: bool = False, log=print) -> Path:
    if fps is None:
        fps = 60 if min(c.fps for c in clips.values()) >= 50 else 30
    font = find_font()
    if (plan.get("title") or plan.get("outro_text")) and not font:
        log("  (no font found - skipping text overlays)")
    work = Path(tempfile.mkdtemp(prefix="driftcut_"))
    try:
        parts, total = [], 0.0
        n = len(plan["segments"])
        for i, seg in enumerate(plan["segments"]):
            text = plan.get("title", "") if i == 0 else (plan.get("outro_text", "") if i == n - 1 else "")
            part = work / f"seg_{i:03d}.mp4"
            log(f"  rendering shot {i + 1}/{n}: {seg['clip']} {seg['start']:.2f}-{seg['end']:.2f}s"
                f"{' x' + str(seg['speed']) if seg['speed'] != 1 else ''}{' [' + seg['effect'] + ']' if seg['effect'] != 'none' else ''}")
            total += render_segment(seg, clips[seg["clip"]], part, plan, fps, work, text, font, smooth_slowmo)
            parts.append(part)
        lst = work / "list.txt"
        lst.write_text("".join(f"file '{p.as_posix()}'\n" for p in parts))
        joined = work / "joined.mp4"
        run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", str(joined)])

        output.parent.mkdir(parents=True, exist_ok=True)
        if music and plan.get("music_volume", 0) > 0:
            log("  mixing soundtrack")
            mv = plan["music_volume"]
            fo = max(total - 1.5, 0)
            run(["ffmpeg", "-y", "-v", "error", "-i", str(joined), "-ss", f"{music_start:.3f}", "-i", music,
                 "-filter_complex",
                 f"[1:a]atrim=0:{total:.3f},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,"
                 f"volume={mv},afade=t=in:d=0.05,afade=t=out:st={fo:.3f}:d=1.5[m];"
                 f"[0:a][m]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[a]",
                 "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "256k",
                 "-movflags", "+faststart", str(output)])
        elif plan.get("mute"):
            run(["ffmpeg", "-y", "-v", "error", "-i", str(joined), "-map", "0:v", "-c", "copy", "-an",
                 "-movflags", "+faststart", str(output)])
        else:
            run(["ffmpeg", "-y", "-v", "error", "-i", str(joined), "-c", "copy", "-movflags", "+faststart", str(output)])
        log(f"  done: {output} ({total:.1f}s)")
        return output
    finally:
        if keep_temp:
            log(f"  temp files kept in {work}")
        else:
            shutil.rmtree(work, ignore_errors=True)
