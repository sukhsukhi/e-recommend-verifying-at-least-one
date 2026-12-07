"""Seamless loops for Instagram: the video should never look like it ends.

How it works
1. Look at the first and last `search` seconds and find the pair of frames (one near the start, one near the
   end) that look most alike - car in the same place, same framing, same brightness.
2. Trim the video so it runs from the start match to the end match.
3. Hide the join: the last `xfade` seconds dissolve into the first `xfade` seconds, so the final frame *is*
   the opening frame and the restart is invisible. Audio (if any) is crossfaded the same way.
4. Optionally make the loop a whole number of musical bars, so a track added in Instagram stays on beat
   every time the video restarts.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

from .media import probe, run

FW, FH = 72, 128  # tiny frames for comparing


def _frames(path: str, start: float, dur: float, fps: float) -> np.ndarray:
    res = run(["ffmpeg", "-v", "error", "-ss", f"{max(start, 0):.3f}", "-t", f"{dur:.3f}", "-i", path, "-vf",
               f"fps={fps},scale={FW}:{FH},format=gray", "-f", "rawvideo", "-"])
    buf = np.frombuffer(res.stdout, dtype=np.uint8)
    n = len(buf) // (FW * FH)
    return buf[: n * FW * FH].reshape(n, FH, FW).astype(np.float32)


def _edges(a: np.ndarray) -> np.ndarray:
    gx = np.abs(np.diff(a, axis=1, append=a[:, -1:]))
    gy = np.abs(np.diff(a, axis=0, append=a[-1:, :]))
    return gx + gy


def _diff(a: np.ndarray, b: np.ndarray) -> float:
    """How different two frames look (0 = identical).
    - edges: outlines of the car and track lines, so a small car in the wrong place still counts
    - coarse layout: where the big shapes are (framing / camera direction)
    - brightness: exposure jumps are very visible on a loop"""
    ea, eb = _edges(a), _edges(b)
    edge = float(np.mean(np.abs(ea - eb)))
    ca = a.reshape(FH // 16, 16, FW // 8, 8).mean(axis=(1, 3))
    cb = b.reshape(FH // 16, 16, FW // 8, 8).mean(axis=(1, 3))
    coarse = float(np.mean(np.abs((ca - ca.mean()) - (cb - cb.mean()))))
    return 1.0 * edge + 1.0 * coarse + 0.3 * abs(float(a.mean() - b.mean()))


def find_loop_points(path: str, search: float = 4.0, fps: float = 15, bpm: float | None = None,
                     trim_weight: float = 0.25) -> dict:
    """Best (start, end) so frame(end) ~ frame(start). Returns times and seam scores."""
    info = probe(Path(path), "x")
    dur = info.duration
    search = min(search, dur / 3)
    head = _frames(path, 0, search, fps)
    tail_start = dur - search
    tail = _frames(path, tail_start, search, fps)
    bar = 4 * 60 / bpm if bpm else None
    best = None
    for i in range(len(head)):
        for j in range(len(tail)):
            s, e = i / fps, tail_start + j / fps
            d = _diff(head[i], tail[j])
            cost = d + trim_weight * (s + (dur - e))  # don't throw away more than needed
            if bar:
                L = e - s
                cost += 8.0 * abs(L - round(L / bar) * bar)  # whole bars keep added music on beat
            if best is None or cost < best[0]:
                best = (cost, s, e, d)
    naive = _diff(head[0], tail[-1])
    return {"start": round(best[1], 3), "end": round(best[2], 3), "seam_diff": round(best[3], 2),
            "search": search,
            "naive_seam_diff": round(naive, 2), "duration": dur}


def make_loop(src: str, out: str, search: float = 4.0, xfade: float = 0.4, bpm: float | None = None,
              log=print) -> dict:
    """Write a seamless-looping copy of `src` to `out`. Returns a small report."""
    info = probe(Path(src), "x")
    pts = find_loop_points(src, search=search)  # seam chosen purely on how it looks
    s, e = pts["start"], pts["end"]
    D = min(xfade, (e - s) / 4)
    stretch = 1.0
    if bpm:  # land on whole bars by a tiny, invisible speed change instead of moving the seam
        bar = 4 * 60 / bpm
        L = e - s - D
        target = max(bar, round(L / bar) * bar)
        stretch = target / L
        if abs(stretch - 1) > 0.06:  # too much: let the bar length influence the seam choice instead
            pts = find_loop_points(src, search=search, bpm=bpm)
            s, e = pts["start"], pts["end"]
            L = e - s - D
            target = max(bar, round(L / bar) * bar)
            stretch = target / L
    fps = round(info.fps) or 30
    # body: [s+D, e-D)  then  dissolve( [e-D, e) -> [s, s+D) )
    v = (f"[0:v]trim=start={s + D:.4f}:end={e - D:.4f},setpts=PTS-STARTPTS[body];"
         f"[0:v]trim=start={e - D:.4f}:end={e:.4f},setpts=PTS-STARTPTS[tail];"
         f"[0:v]trim=start={s:.4f}:end={s + D:.4f},setpts=PTS-STARTPTS[head];"
         f"[tail][head]xfade=transition=fade:duration={D:.4f}:offset=0[seam];"
         f"[body][seam]concat=n=2:v=1:a=0,setpts=PTS*{stretch:.5f},fps={fps},format=yuv420p[v]")
    maps = ["-map", "[v]"]
    if info.has_audio:
        v += (f";[0:a]atrim=start={s + D:.4f}:end={e - D:.4f},asetpts=PTS-STARTPTS[ab];"
              f"[0:a]atrim=start={e - D:.4f}:end={e:.4f},asetpts=PTS-STARTPTS[at];"
              f"[0:a]atrim=start={s:.4f}:end={s + D:.4f},asetpts=PTS-STARTPTS[ah];"
              f"[at][ah]acrossfade=d={D:.4f}:c1=tri:c2=tri[as];[ab][as]concat=n=2:v=0:a=1,"
              f"atempo={1 / stretch:.5f}[a]")
        maps += ["-map", "[a]", "-c:a", "aac", "-b:a", "192k"]
    run(["ffmpeg", "-v", "error", "-y", "-i", src, "-filter_complex", v, *maps, "-c:v", "libx264", "-preset",
         "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709",
         "-colorspace", "bt709", "-movflags", "+faststart", out])
    # verify: compare the looped file's last frame with its first frame
    o = probe(Path(out), "x")
    first = _frames(out, 0, 0.1, 30)[0]
    res = run(["ffmpeg", "-v", "error", "-sseof", "-0.2", "-i", out, "-vf", f"scale={FW}:{FH},format=gray",
               "-f", "rawvideo", "-"])
    buf = np.frombuffer(res.stdout, dtype=np.uint8)
    last = buf[-FW * FH:].reshape(FH, FW).astype(np.float32)
    report = {**pts, "crossfade": round(D, 3), "loop_length": round(o.duration, 3), "speed_change": round(1 / stretch, 4),
              "final_seam_diff": round(_diff(first, last), 2)}
    if bpm:
        bar = 4 * 60 / bpm
        report["bars"] = round(o.duration / bar, 2)
    seam_sheet(out, Path(out).with_suffix(".seam.jpg"))
    log(f"  loop: kept {s:.2f}s-{e:.2f}s, crossfade {D:.2f}s, speed x{1 / stretch:.3f}, seam difference "
        f"{report['naive_seam_diff']} -> {pts['seam_diff']} (lower = smoother)")
    return report


def seam_sheet(path: str, out: Path) -> Path:
    """Last 3 frames | first 3 frames - what the viewer sees as the video restarts."""
    tail, head = out.with_suffix(".tail.jpg"), out.with_suffix(".head.jpg")
    run(["ffmpeg", "-v", "error", "-y", "-sseof", "-0.12", "-i", path, "-vf", "scale=-2:320,tile=3x1",
         "-frames:v", "1", str(tail)])
    run(["ffmpeg", "-v", "error", "-y", "-i", path, "-vf", "select='lt(n\\,3)',scale=-2:320,tile=3x1",
         "-frames:v", "1", "-vsync", "0", str(head)])
    run(["ffmpeg", "-v", "error", "-y", "-i", str(tail), "-i", str(head), "-filter_complex",
         "[0][1]hstack,pad=iw+12:ih:(ow-iw)/2*0:0:color=red", str(out)])
    tail.unlink(missing_ok=True)
    head.unlink(missing_ok=True)
    return out


if __name__ == "__main__":  # pragma: no cover
    import sys
    print(json.dumps(make_loop(sys.argv[1], sys.argv[2]), indent=1))
