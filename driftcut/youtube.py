"""YouTube mode: long-form, chronological, chaptered vlog edits from a big pile of event clips.

Pipeline (each step resumable, state lives in a work folder):
  ingest  - list a Drive folder / files, download one at a time, read the real filming time from the
            iPhone metadata, make a compact 1080p working copy (HDR tone-mapped, <=60fps), delete the original
  sheets  - one contact sheet per clip (a frame every 2s) for checking by eye
  label   - per-2s-window labels: Claude vision, a hand-written labels file, or offline fallback
  plan    - sort by filming time, split into chapters at time gaps, pick the best takes per chapter to hit the
            target length, add a cold-open teaser, chapter title cards and a slow-mo highlights reel
  render  - 16:9 1920x1080; portrait clips sit over a blurred copy of themselves; original sound kept and
            loudness-normalised for YouTube; writes chapter timestamps and thumbnail candidates
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import shutil
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from .analyze import analyze_clip, score_all
from .media import VIDEO_EXTS, find_media, probe, run
from .vision import Window, make_windows

W, H = 1920, 1080
FONT = next((f for f in ("/usr/share/fonts/opentype/inter/Inter-Bold.otf",
                         "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf") if Path(f).exists()), None)
HDR_TO_SDR = ("zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,"
              "zscale=t=bt709:m=bt709:r=tv,format=yuv420p")
WIN_LEN = 2.0


# ------------------------------------------------------------------------------------------- ingest

def filmed_at(path: Path) -> str:
    """ISO time the clip was filmed (iPhone creationdate keeps the local time zone)."""
    out = run(["ffprobe", "-v", "error", "-show_entries", "format_tags:stream_tags", "-of", "json", str(path)]).stdout
    data = json.loads(out)
    tags = dict(data.get("format", {}).get("tags", {}))
    for s in data.get("streams", []):
        for k, v in s.get("tags", {}).items():
            tags.setdefault(k, v)
    for key in ("com.apple.quicktime.creationdate", "creation_time"):
        if tags.get(key):
            v = tags[key].replace("Z", "+00:00")
            if len(v) > 5 and v[-5] in "+-" and v[-3] != ":":
                v = v[:-2] + ":" + v[-2:]
            try:
                return dt.datetime.fromisoformat(v).isoformat()
            except ValueError:
                pass
    return dt.datetime.fromtimestamp(path.stat().st_mtime, dt.timezone.utc).isoformat()


def make_working_copy(src: Path, dst: Path) -> None:
    info = probe(src, "x")
    long_side = "1920"
    scale = (f"scale='if(gt(iw,ih),{long_side},-2)':'if(gt(iw,ih),-2,{long_side})':flags=lanczos")
    vf = ([HDR_TO_SDR] if info.hdr else []) + [scale] + (["fps=60"] if info.fps > 61 else [])
    base = ["ffmpeg", "-v", "error", "-y", "-i", str(src), "-vf", ",".join(vf), "-c:v", "libx264", "-preset",
            "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709",
            "-colorspace", "bt709", "-movflags", "+faststart"]
    tmp = dst.with_suffix(".part.mp4")
    try:
        run(base + ["-map", "0:v:0", "-map", "0:a:0?", "-c:a", "aac", "-b:a", "160k", str(tmp)])
    except RuntimeError:  # undecodable audio track (iPhone slo-mo) -> video only
        run(base + ["-map", "0:v:0", "-an", str(tmp)])
    tmp.rename(dst)


def ingest(sources: list[str], work: Path, log=print, workers: int = 2) -> list[dict]:
    from .fetch import FOLDER_RE, fetch, is_url, list_drive_folder
    work.mkdir(parents=True, exist_ok=True)
    (work / "clips").mkdir(exist_ok=True)
    man_path = work / "manifest.json"
    manifest = json.loads(man_path.read_text()) if man_path.exists() else {}

    items: list[tuple[str, str, str]] = []  # (key, name, source)
    for s in sources:
        if is_url(s) and FOLDER_RE.search(s):
            files = list_drive_folder(s)
            log(f"  Drive folder: {len(files)} files")
            items += [(fid, name, fid) for fid, name in files]
        elif is_url(s):
            items.append((s, s.rsplit("/", 2)[-2] if "/d/" in s else s, s))
        elif "|" in s and "/" not in s.split("|")[0]:  # "drive_file_id|original name"
            fid, name = s.split("|", 1)
            items.append((fid, name, fid))
        else:
            for p in find_media(Path(s).expanduser(), VIDEO_EXTS):
                items.append((str(p.resolve()), p.name, str(p)))
    items = [i for i in items if Path(i[1]).suffix.lower() in VIDEO_EXTS or is_url(i[2]) or len(i[2]) > 20]

    def one(item):
        key, name, src = item
        if key in manifest and Path(manifest[key]["path"]).exists():
            return None
        if Path(name).suffix and Path(name).suffix.lower() not in VIDEO_EXTS:
            return None  # photos etc.
        local = Path(src) if Path(src).exists() else fetch(src, log=lambda m: None)
        try:
            when = filmed_at(local)
            dst = work / "clips" / (Path(name).stem.replace(" ", "_")[:40] + "_" + hashlib.md5(key.encode()).hexdigest()[:6] + ".mp4")
            make_working_copy(local, dst)
            info = probe(dst, "x")
            rec = {"key": key, "name": name, "path": str(dst), "filmed": when, "duration": info.duration,
                   "fps": info.fps, "w": info.width, "h": info.height, "has_audio": info.has_audio}
        finally:
            if not Path(src).exists():  # downloaded: free the disk straight away
                local.unlink(missing_ok=True)
        return rec

    todo = [i for i in items if not (i[0] in manifest and Path(manifest[i[0]]["path"]).exists())]
    log(f"  {len(items)} clips, {len(items) - len(todo)} already done, {len(todo)} to process")
    done = 0
    with ThreadPoolExecutor(workers) as ex:
        for item, rec in zip(todo, ex.map(lambda i: _safe(one, i, log), todo)):
            done += 1
            if rec:
                manifest[rec["key"]] = rec
                man_path.write_text(json.dumps(manifest, indent=1))
            log(f"  [{done}/{len(todo)}] {item[1]}{'' if rec else ' (skipped)'}")
    return sorted(manifest.values(), key=lambda r: r["filmed"])


def _safe(fn, item, log):
    try:
        return fn(item)
    except Exception as e:  # noqa: BLE001 - one bad file shouldn't stop 200
        log(f"  ! {item[1]}: {str(e).splitlines()[0][:150]}")
        return None


# ------------------------------------------------------------------------------------------- analyse / label

def dedupe(clips: list[dict]) -> list[dict]:
    """Drop re-uploads: same filming time (to the second) and same length = same clip."""
    seen, out = set(), []
    for c in sorted(clips, key=lambda r: r["filmed"]):
        key = (c["filmed"][:19], round(c["duration"], 1))
        if key in seen:
            continue
        seen.add(key)
        out.append(c)
    return out


def clip_ids(clips: list[dict]) -> dict[str, dict]:
    return {f"v{i + 1:03d}": c for i, c in enumerate(dedupe(clips))}


def analyse(clips: dict[str, dict], work: Path, log=print) -> list[Window]:
    cache = work / "windows.json"
    if cache.exists():
        data = json.loads(cache.read_text())
        if set(data["clips"]) == set(clips):
            return [Window(**w) for w in data["windows"]]
    analyses = []
    for cid, c in clips.items():
        info = probe(Path(c["path"]), cid)
        log(f"  analysing {cid} {c['name']} ({info.duration:.0f}s)")
        analyses.append(analyze_clip(info))
    score_all(analyses)
    windows = make_windows(analyses, length=WIN_LEN, min_action=0.0)
    from .vision import label_offline
    label_offline(windows, {a.info.id: a for a in analyses}, {cid: c["path"] for cid, c in clips.items()})
    for w in windows:
        w.section, w.source = "drift", "none"  # kind; colour areas aren't meaningful across a whole event
    cache.write_text(json.dumps({"clips": list(clips), "windows": [w.to_dict() for w in windows]}))
    return windows


def contact_sheets(clips: dict[str, dict], work: Path) -> Path:
    d = work / "sheets"
    d.mkdir(exist_ok=True)
    for cid, c in clips.items():
        out = d / f"{cid}.jpg"
        if out.exists():
            continue
        n = max(1, int(c["duration"] // 2) + 1)
        cols = min(n, 10)
        rows = (n + cols - 1) // cols
        txt = (f",drawtext=fontfile={FONT}:text='{cid} %{{eif\\:t\\:d}}s':x=3:y=3:fontsize=14:fontcolor=yellow:"
               "box=1:boxcolor=black@0.7") if FONT else ""
        run(["ffmpeg", "-v", "error", "-y", "-i", c["path"], "-vf", f"fps=1/2,scale=-2:200{txt},tile={cols}x{rows}",
             "-frames:v", "1", str(out)])
    return d


def apply_clip_labels(windows: list[Window], path: Path) -> None:
    """Hand labels per clip: {"v001": {"kind": "drift", "bad": [[0, 4]], "best": [[10, 16]], "section": "..."}}.
    Unlisted clips keep their analysed scores; 'skip': true drops the whole clip."""
    labels = json.loads(path.read_text())
    for w in windows:
        lab = labels.get(w.clip)
        if not lab:
            continue
        w.source = "labels"
        if lab.get("skip"):
            w.usable, w.issues = False, ["skipped"]
            continue
        w.section = lab.get("kind", w.section)
        mid = (w.start + w.end) / 2
        if any(a <= mid <= b for a, b in lab.get("bad", [])):
            w.usable, w.issues = False, ["bad"]
        if any(a <= mid <= b for a, b in lab.get("best", [])):
            w.closeness = max(w.closeness, 9.0)
            w.smoothness = max(w.smoothness, 8.0)
        elif "closeness" in lab:
            w.closeness = float(lab["closeness"])


# ------------------------------------------------------------------------------------------- plan

def _takes(windows: list[Window], min_len=3.0, max_len=7.0) -> list[dict]:
    """Merge runs of consecutive usable windows into takes of min_len..max_len seconds."""
    out = []
    by_clip: dict[str, list[Window]] = {}
    for w in windows:
        by_clip.setdefault(w.clip, []).append(w)
    for cid, ws in by_clip.items():
        ws.sort(key=lambda w: w.start)
        run_: list[Window] = []
        for w in ws + [None]:
            if w is not None and w.usable and (not run_ or abs(w.start - run_[-1].end) < 0.05):
                run_.append(w)
                continue
            # flush the run into takes
            while run_:
                n = max(1, min(len(run_), int(max_len // WIN_LEN)))
                chunk, run_ = run_[:n], run_[n:]
                if len(run_) * WIN_LEN < min_len and run_:  # don't leave a stub
                    chunk += run_
                    run_ = []
                length = chunk[-1].end - chunk[0].start
                if length >= min_len - 0.01 or (length >= WIN_LEN and np.mean([c.closeness for c in chunk]) >= 8):
                    out.append({"clip": cid, "start": chunk[0].start, "end": min(chunk[-1].end, chunk[0].start + max_len),
                                "score": float(np.mean([c.score() for c in chunk])),
                                "close": float(np.max([c.closeness for c in chunk])),
                                "kind": chunk[0].section, "best": max(chunk, key=lambda c: c.score())})
            run_ = [w] if (w is not None and w.usable) else []
    return out


def chapters_by_time(clips: dict[str, dict], gap_min: float = 45) -> list[list[str]]:
    ids = sorted(clips, key=lambda c: clips[c]["filmed"])
    chapters: list[list[str]] = []
    prev_end = None
    for cid in ids:
        t = dt.datetime.fromisoformat(clips[cid]["filmed"])
        if prev_end is None or (t - prev_end).total_seconds() > gap_min * 60 or t.date() != prev_end.date():
            chapters.append([])
        chapters[-1].append(cid)
        prev_end = t + dt.timedelta(seconds=clips[cid]["duration"])
    # fold tiny chapters into a neighbour
    merged: list[list[str]] = []
    for ch in chapters:
        if merged and len(ch) < 3:
            merged[-1].extend(ch)
        else:
            merged.append(ch)
    if len(merged) > 1 and len(merged[0]) < 3:
        merged[1] = merged[0] + merged[1]
        merged.pop(0)
    return merged


def _chapter_name(clips: dict[str, dict], ids: list[str], day_index: dict) -> str:
    t = dt.datetime.fromisoformat(clips[ids[0]]["filmed"])
    part = "Morning" if t.hour < 12 else "Afternoon" if t.hour < 17 else "Evening"
    return f"Day {day_index[t.date()]} - {t.strftime('%A')} {part}"


def plan_youtube(clips: dict[str, dict], windows: list[Window], minutes: float = 15, title: str = "",
                 teaser: bool = True, highlights: bool = True, card_len: float = 2.5) -> dict:
    target = minutes * 60
    takes = _takes(windows)
    if not takes:
        raise RuntimeError("No usable footage found.")
    chapters = chapters_by_time(clips)
    days = sorted({dt.datetime.fromisoformat(clips[c[0]]["filmed"]).date() for c in chapters})
    day_index = {d: i + 1 for i, d in enumerate(days)}

    teaser_len = 12.0 if teaser else 0
    hl_len = min(75.0, 0.08 * target) if highlights else 0
    cards = (len(chapters) + 1 + (1 if highlights else 0)) * card_len
    body = max(60.0, target - teaser_len - hl_len - cards)

    # budget per chapter ~ amount of good material (sub-linear so small chapters still get a fair share)
    mat = []
    for ch in chapters:
        s = sum(t["end"] - t["start"] for t in takes if t["clip"] in ch)
        mat.append(s ** 0.7 if s else 0)
    tot = sum(mat) or 1
    budgets = [body * m / tot for m in mat]

    segments: list[dict] = []
    if teaser:
        top = sorted(takes, key=lambda t: -t["close"])[:16]
        top = sorted(top, key=lambda t: -t["score"])[:6]
        for t in top:
            b = t["best"]
            segments.append({"clip": t["clip"], "start": b.start, "end": b.start + 2.0, "speed": 1.0, "part": "teaser"})
    segments.append({"card": title or "", "sub": "", "len": card_len + 0.5, "part": "title"})

    chapter_marks = []
    for ch, budget in zip(chapters, budgets):
        pool = sorted([t for t in takes if t["clip"] in ch], key=lambda t: -t["score"])
        if not pool or budget < 5:
            continue
        chosen, used, per_clip = [], 0.0, {}
        for t in pool:
            if used >= budget:
                break
            if per_clip.get(t["clip"], 0) >= 2:  # variety: max 2 takes from one clip
                continue
            chosen.append(t)
            per_clip[t["clip"]] = per_clip.get(t["clip"], 0) + 1
            used += t["end"] - t["start"]
        if used < budget * 0.8:  # allow a third take per clip if material is thin
            for t in pool:
                if used >= budget:
                    break
                if t not in chosen:
                    chosen.append(t)
                    used += t["end"] - t["start"]
        chosen.sort(key=lambda t: (clips[t["clip"]]["filmed"], t["start"]))  # tell it in order
        name = _chapter_name(clips, ch, day_index)
        chapter_marks.append(name)
        segments.append({"card": name, "sub": "", "len": card_len, "part": "chapter"})
        for i, t in enumerate(chosen):
            seg = {"clip": t["clip"], "start": round(t["start"], 3), "end": round(t["end"], 3),
                   "speed": 1.0, "part": name}
            if i == 0:  # lower-third caption on the chapter's first shot
                when = dt.datetime.fromisoformat(clips[t["clip"]]["filmed"])
                seg["lower"] = " \u00b7 ".join(x for x in (title, name, when.strftime("%H:%M")) if x)
            segments.append(seg)

    if highlights:
        segments.append({"card": "Highlights", "sub": "", "len": card_len, "part": "chapter"})
        best = sorted(takes, key=lambda t: -(0.7 * t["close"] + 0.3 * t["score"]))
        picked, total = [], 0.0
        for t in best:
            if total >= hl_len:
                break
            if any(p["clip"] == t["clip"] for p in picked):
                continue
            picked.append(t)
            total += 4.0
        for t in sorted(picked, key=lambda t: t["close"]):  # build up to the best one
            b = t["best"]
            segments.append({"clip": t["clip"], "start": b.start, "end": b.start + 2.0, "speed": 0.5,
                             "part": "Highlights"})
    segments.append({"card": "Thanks for watching", "sub": "", "len": 3.0, "part": "outro"})

    total = sum(s["len"] if "card" in s else (s["end"] - s["start"]) / s["speed"] for s in segments)
    return {"title": title, "minutes": minutes, "segments": segments, "chapters": chapter_marks,
            "total": round(total, 1), "sources": {cid: c["path"] for cid, c in clips.items()}}


# ------------------------------------------------------------------------------------------- render

def _layout(src_w: int, src_h: int) -> str:
    if src_h > src_w:  # portrait: sharp clip over a blurred, darkened fill of itself
        return (f"split[a][b];[a]scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},"
                f"gblur=sigma=40,eq=brightness=-0.06:saturation=0.9[bg];"
                f"[b]scale=-2:{H}:flags=lanczos[fg];[bg][fg]overlay=(W-w)/2:0")
    return f"scale={W}:{H}:force_original_aspect_ratio=increase:flags=lanczos,crop={W}:{H}"


def _esc(t: str) -> str:
    return t.replace("\\", "\\\\").replace(":", "\\:").replace("'", "’").replace("%", "\\%")


def render_card(text: str, sub: str, bg_clip: str | None, bg_t: float, length: float, out: Path, info=None) -> None:
    fade = 0.4
    if bg_clip:
        lay = _layout(info.width, info.height)
        vf = (f"[0:v]trim=start={bg_t:.3f}:duration=0.04,setpts=PTS-STARTPTS,{lay},gblur=sigma=12,"
              f"eq=brightness=-0.25,loop=loop={int(length * 30)}:size=1,fps=30,trim=duration={length:.3f}")
        inp = ["-i", bg_clip]
    else:
        vf = f"[0:v]fps=30"
        inp = ["-f", "lavfi", "-i", f"color=c=0x101010:s={W}x{H}:d={length:.3f}:r=30"]
    if FONT and text:
        vf += (f",drawtext=fontfile={FONT}:text='{_esc(text)}':fontsize=112:fontcolor=white:"
               f"x=(w-text_w)/2:y=(h-text_h)/2:shadowcolor=black@0.6:shadowx=3:shadowy=3")
    vf += f",fade=t=in:d={fade},fade=t=out:st={length - fade:.3f}:d={fade},format=yuv420p[v]"
    run(["ffmpeg", "-v", "error", "-y", *inp, "-f", "lavfi", "-t", f"{length:.3f}", "-i",
         "anullsrc=r=48000:cl=stereo", "-filter_complex", vf, "-map", "[v]", "-map", "1:a", "-t", f"{length:.3f}",
         "-r", "30", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-c:a", "aac", "-ar", "48000",
         "-video_track_timescale", "90000", str(out)])


def _lower_third(text: str, out_len: float) -> str:
    if not (FONT and text):
        return ""
    a0, a1 = 0.4, min(out_len - 0.3, 4.0)
    alpha = f"if(lt(t,{a0}),0,if(lt(t,{a0 + 0.35}),(t-{a0})/0.35,if(lt(t,{a1}),1,max(0,1-(t-{a1})/0.35))))"
    return (f",drawbox=x=0:y=ih*0.80:w=iw*0.62:h=ih*0.085:color=black@0.45:t=fill:"
            f"enable='between(t,{a0},{a1 + 0.35})',"
            f"drawtext=fontfile={FONT}:text='{_esc(text)}':fontsize=40:fontcolor=white:x=w*0.035:"
            f"y=h*0.80+(h*0.085-text_h)/2:alpha='{alpha}'")


def render_clip(seg: dict, path: str, info, out: Path, grade: str) -> float:
    src_len = seg["end"] - seg["start"]
    out_len = src_len / seg["speed"]
    vf = f"[0:v]setpts=PTS/{seg['speed']},fps=30,{_layout(info.width, info.height)}"
    if grade:
        vf += "," + grade
    vf += _lower_third(seg.get("lower", ""), out_len)
    vf += ",format=yuv420p[v]"  # clean hard cuts (no dip to black between shots)
    f = min(0.25, out_len / 4)
    if info.has_audio and seg["speed"] == 1.0:
        af = (f"[0:a]volume={seg.get('vol', 1.0)},afade=t=in:d={f:.3f},afade=t=out:st={out_len - f:.3f}:d={f:.3f},"
              "aresample=48000,aformat=channel_layouts=stereo[a]")
        extra = []
    else:  # slow-mo: slowed engine noise sounds odd - go quiet
        af = "[1:a]anull[a]"
        extra = ["-f", "lavfi", "-t", f"{out_len:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
    run(["ffmpeg", "-v", "error", "-y", "-ss", f"{seg['start']:.3f}", "-t", f"{src_len:.3f}", "-i", path, *extra,
         "-filter_complex", vf + ";" + af, "-map", "[v]", "-map", "[a]", "-t", f"{out_len:.3f}", "-r", "30",
         "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-c:a", "aac", "-ar", "48000",
         "-video_track_timescale", "90000", str(out)])
    return out_len


CLEAN_GRADE = ("eq=contrast=1.06:saturation=1.05:gamma=1.02:brightness=0.01,vibrance=intensity=0.18,"
               "colorbalance=rh=0.02:bh=-0.02,unsharp=5:5:0.35")


def render_photo(seg: dict, out: Path, grade: str) -> float:
    """A still photo as a shot: same 16:9 layout as clips (blurred fill for portrait), slow push-in, silent."""
    from PIL import Image
    L = float(seg["len"])
    with Image.open(seg["photo"]) as im:
        w, h = im.size
    n = int(round(L * 30))
    zoom = seg.get("zoom_to", 1.08)
    vf = (f"[0:v]{_layout(w, h)},scale={W * 2}:{H * 2},"
          f"zoompan=z='1+{zoom - 1:.3f}*on/{max(n - 1, 1)}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:"
          f"s={W}x{H}:fps=30")
    if grade:
        vf += "," + grade
    vf += _lower_third(seg.get("lower", ""), L) + ",format=yuv420p[v]"
    run(["ffmpeg", "-v", "error", "-y", "-loop", "1", "-framerate", "30", "-t", f"{L:.3f}", "-i", seg["photo"],
         "-f", "lavfi", "-t", f"{L:.3f}", "-i", "anullsrc=r=48000:cl=stereo", "-filter_complex", vf,
         "-map", "[v]", "-map", "1:a", "-t", f"{L:.3f}", "-r", "30", "-c:v", "libx264", "-preset", "veryfast",
         "-crf", "19", "-c:a", "aac", "-ar", "48000", "-video_track_timescale", "90000", str(out)])
    return L


def photo_to_jpg(src: str, dst: str, max_side: int = 3840) -> str:
    """HEIC/JPG -> upright JPG (applies the phone's rotation flag)."""
    from PIL import Image, ImageOps
    try:
        import pillow_heif
        pillow_heif.register_heif_opener()
    except ImportError:
        pass
    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        im.thumbnail((max_side, max_side))
        im.save(dst, quality=93)
    return dst


def render_youtube(plan: dict, out: Path, log=print, grade: str = CLEAN_GRADE, music: bool = True) -> Path:
    work = Path(tempfile.mkdtemp(prefix="driftcut_yt_", dir=out.parent))
    used = {x["clip"] for x in plan["segments"] if "clip" in x}
    infos = {cid: probe(Path(p), cid) for cid, p in plan["sources"].items() if cid in used}
    parts, t, marks = [], 0.0, []
    timeline = []  # (part, start, end) in output time, for the soundtrack
    segs = plan["segments"]
    try:
        for i, s in enumerate(segs):
            part = work / f"p{i:04d}.mp4"
            if "card" in s:
                nxt = next((x for x in segs[i + 1:] if "clip" in x), None)
                if s["part"] in ("chapter", "title"):
                    marks.append((t, s["card"] or plan.get("title") or "Intro"))
                if nxt:
                    render_card(s["card"], s.get("sub", ""), plan["sources"][nxt["clip"]], nxt["start"], s["len"],
                                part, infos[nxt["clip"]])
                else:
                    render_card(s["card"], s.get("sub", ""), None, 0, s["len"], part)
                d = s["len"]
            else:
                if s.get("chapter_mark"):  # chapters without title cards: mark where the section's first clip starts
                    marks.append((t, s["chapter_mark"]))
                if "photo" in s:
                    d = render_photo(s, part, grade)
                else:
                    d = render_clip(s, plan["sources"][s["clip"]], infos[s["clip"]], part, grade)
            parts.append(part)
            timeline.append((s.get("part", ""), t, t + d))
            t += d
            if i % 10 == 0:
                log(f"  rendered {i + 1}/{len(segs)} ({t / 60:.1f} min)")
        lst = work / "list.txt"
        lst.write_text("".join(f"file '{p.as_posix()}'\n" for p in parts))
        joined = work / "joined.mp4"
        run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", str(joined)])
        if music:
            log("  building the soundtrack")
            mwav = work / "music.wav"
            build_soundtrack(plan, timeline, mwav)
            log("  mixing music under the engine/crowd sound and normalising loudness for YouTube")
            run(["ffmpeg", "-v", "error", "-y", "-i", str(joined), "-i", str(mwav), "-filter_complex",
                 "[0:a]asplit=2[orig][key];[1:a]aresample=48000[mus];"
                 "[mus][key]sidechaincompress=threshold=0.03:ratio=6:attack=40:release=600:makeup=1[duck];"
                 "[orig][duck]amix=inputs=2:normalize=0:duration=first,loudnorm=I=-14:TP=-1.5:LRA=11,"
                 "alimiter=limit=0.70:level=false[a]",
                 "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
                 "-movflags", "+faststart", str(out)])
        else:
            log("  normalising loudness for YouTube")
            run(["ffmpeg", "-v", "error", "-y", "-i", str(joined), "-c:v", "copy", "-af",
                 "loudnorm=I=-14:TP=-1.5:LRA=11,alimiter=limit=0.70:level=false", "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
                 "-movflags", "+faststart", str(out)])
    finally:
        shutil.rmtree(work, ignore_errors=True)
    # chapters for the description (YouTube: first at 0:00, each >= 10s)
    marks[0] = (0.0, "Intro")
    lines = [f"{int(m // 60)}:{int(m % 60):02d} {name}" for m, name in marks]
    out.with_suffix(".chapters.txt").write_text("\n".join(lines) + "\n")
    log(f"  done: {out} ({t / 60:.1f} min)")
    return out


def speech_dips(path: str, hop: float = 0.05) -> tuple[np.ndarray, np.ndarray]:
    """Voice-band loudness over time - pauses in speech are its dips (works in a noisy hall too)."""
    from .media import read_audio
    sr = 16000
    y = read_audio(path, sr)
    if not len(y):
        return np.zeros(1), np.zeros(1)
    X = np.fft.rfft(y)
    f = np.fft.rfftfreq(len(y), 1 / sr)
    X[(f < 250) | (f > 3500)] = 0  # keep the voice band
    v = np.fft.irfft(X, len(y))
    n = int(hop * sr)
    m = len(v) // n
    e = np.sqrt((v[: m * n].reshape(m, n) ** 2).mean(axis=1))
    e = np.convolve(e, np.ones(4) / 4, mode="same")
    return np.arange(m) * hop, e


def snap_to_pause(path: str, t: float, window: float = 1.2) -> float:
    """Move a cut point to the quietest moment (a speech pause) within +-window seconds."""
    ts, e = speech_dips(path)
    sel = (ts >= t - window) & (ts <= t + window)
    if not sel.any():
        return t
    return float(ts[sel][np.argmin(e[sel])])


# music mood + level for each part of the video
MOODS = {"teaser": ("hype", 0.9), "title": ("hype", 0.9), "Highlights": ("hard", 0.95),
         "outro": ("chill", 0.7)}
BED = ("chill", 0.28)          # under normal chapters, ducks under engine/crowd sound
BATTLE_BED = ("hard", 0.32)    # under chapters marked as battles


def build_soundtrack(plan: dict, timeline: list[tuple[str, float, float]], out: Path, bpm: float = 88) -> Path:
    """Original beats laid under the video part by part, with crossfades where the mood changes."""
    from .beatmaker import SR, make_track, save_wav
    total = timeline[-1][2] if timeline else 0
    mix = np.zeros(int(total * SR) + SR, dtype=np.float32)
    battles = set(plan.get("battle_chapters", []))
    # merge consecutive timeline entries with the same mood into blocks
    blocks: list[list] = []
    current_chapter = ""
    for part, a, b in timeline:
        if part in ("chapter",):
            continue  # chapter cards share the mood of the chapter that follows
        if part not in MOODS and part not in ("", "chapter"):
            current_chapter = part
        mood = MOODS.get(part) or (BATTLE_BED if current_chapter in battles else BED)
        if blocks and blocks[-1][0] == mood and abs(blocks[-1][2] - a) < 3.5:
            blocks[-1][2] = b
        else:
            blocks.append([mood, a, b])
    # chapter cards were skipped: stretch each block back to the end of the previous one
    for i in range(1, len(blocks)):
        blocks[i][1] = blocks[i - 1][2]
    if blocks:
        blocks[0][1] = 0.0
        blocks[-1][2] = total
    cache: dict = {}
    for i, ((style, level), a, b) in enumerate(blocks):
        dur = b - a + 2.0
        key = (style, i % 3)
        if key not in cache or len(cache[key]) < dur * SR:
            cache[key] = make_track(style, max(dur, 30), bpm=bpm, intro_bars=1 if i == 0 else 0, seed=7 + i % 3)
        y = cache[key][: int(dur * SR)].copy() * level
        fi, fo = int(1.0 * SR), int(1.5 * SR)
        y[:fi] *= np.linspace(0, 1, fi)
        y[-fo:] *= np.linspace(1, 0, fo)
        s0 = int(max(a - 0.5, 0) * SR)
        mix[s0:s0 + len(y)] += y[: len(mix) - s0]
    save_wav(str(out), np.clip(mix, -1, 1))
    return out


def thumbnails(plan: dict, windows: list[Window], out_dir: Path, n: int = 6) -> list[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    best = sorted((w for w in windows if w.usable), key=lambda w: -(0.7 * w.closeness + 0.3 * w.score()))
    paths, seen = [], set()
    for w in best:
        if w.clip in seen:
            continue
        seen.add(w.clip)
        info = probe(Path(plan["sources"][w.clip]), w.clip)
        p = out_dir / f"thumb_{len(paths) + 1}_{w.clip}.jpg"
        run(["ffmpeg", "-v", "error", "-y", "-ss", f"{(w.start + w.end) / 2:.3f}", "-i", plan["sources"][w.clip],
             "-frames:v", "1", "-vf", _layout(info.width, info.height) + ",scale=1280:720", "-q:v", "2", str(p)])
        paths.append(p)
        if len(paths) == n:
            break
    return paths
