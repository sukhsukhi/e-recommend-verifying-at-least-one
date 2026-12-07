"""driftcut command line.

  driftcut edit clips/ -p "30s hype TikTok edit, slow-mo on the best drift" --music track.mp3
  driftcut analyze clips/
  driftcut render edit.plan.json        # re-render after hand-tweaking the plan
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from . import __version__
from .analyze import analyze_clip, find_moments, score_all, summarize
from .media import AUDIO_EXTS, VIDEO_EXTS, ClipInfo, find_media, probe, require_ffmpeg
from .music import analyze_music
from .planner import make_plan
from .render import beat_sync, render


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def load_clips(inputs: list[str]) -> dict[str, ClipInfo]:
    from .fetch import fetch, is_url
    paths: list[Path] = []
    from .fetch import FOLDER_RE, list_drive_folder
    expanded = []
    for i in inputs:  # Drive folder links -> every video file inside
        if is_url(i) and FOLDER_RE.search(i):
            expanded += [fid for fid, name in list_drive_folder(i) if Path(name).suffix.lower() in VIDEO_EXTS]
        else:
            expanded.append(i)
    for i in expanded:
        p = fetch(i, log=log) if (is_url(i) or (len(i) > 20 and not Path(i).exists())) else Path(i).expanduser()
        if not p.exists():
            raise SystemExit(f"Not found: {p}")
        paths += find_media(p, VIDEO_EXTS)
    if not paths:
        raise SystemExit("No video files found.")
    clips = {}
    for n, p in enumerate(paths, 1):
        cid = f"c{n:02d}"
        try:
            clips[cid] = probe(p, cid)
        except Exception as e:  # noqa: BLE001
            log(f"  skipping {p.name}: {e}")
    return clips


def do_analyze(clips: dict[str, ClipInfo], per_clip: int = 8):
    analyses = []
    for c in clips.values():
        log(f"  analysing {c.id} {Path(c.path).name} ({c.duration:.1f}s, {c.width}x{c.height}@{c.fps:.0f})")
        analyses.append(analyze_clip(c))
    score_all(analyses)
    moments = [m for a in analyses for m in find_moments(a, top=per_clip)]
    return analyses, moments


def cmd_analyze(args) -> None:
    clips = load_clips(args.inputs)
    analyses, moments = do_analyze(clips)
    summary = summarize(analyses, moments)
    if args.json:
        print(json.dumps(summary, indent=2))
        return
    names = {c.id: Path(c.path).name for c in clips.values()}
    print("\nTop moments (score = action from motion + engine/tyre sound):")
    for m in sorted(moments, key=lambda m: -m.score)[: args.top]:
        bar = "#" * int(m.score * 20)
        print(f"  {m.score:4.2f} {bar:<20} {names[m.clip]:<30} {m.start:7.2f}s - {m.end:7.2f}s")


def cmd_edit(args) -> None:
    require_ffmpeg()
    clips = load_clips(args.inputs)
    log(f"Found {len(clips)} clip(s). Analysing footage...")
    analyses, moments = do_analyze(clips)
    summary = summarize(analyses, moments)

    music_info, music_path = None, None
    if args.music:
        mp = Path(args.music).expanduser()
        tracks = find_media(mp, AUDIO_EXTS | VIDEO_EXTS) if mp.exists() else []
        if not tracks:
            raise SystemExit(f"Music not found: {mp}")
        music_path = str(tracks[0])
        log(f"Analysing music {Path(music_path).name}...")
        music_info = analyze_music(music_path)
        if args.music_start:
            music_info["duration"] = max(music_info["duration"] - args.music_start, 1)
        log(f"  tempo ~{music_info['tempo']} BPM, {music_info['duration']:.0f}s")

    log("Planning the edit...")
    plan = make_plan(args.prompt, summary, music_info, use_ai=not args.no_ai, model=args.model, log=log)
    if args.aspect:
        plan["aspect"] = args.aspect
    if music_info and plan.get("beat_sync"):
        beat_sync(plan, clips, music_info["beats"], args.music_start)
    plan["prompt"] = args.prompt
    plan["sources"] = {cid: c.path for cid, c in clips.items()}
    plan["music"] = music_path
    plan["music_start"] = args.music_start
    total = sum((s["end"] - s["start"]) / s["speed"] for s in plan["segments"])
    log(f"  planner: {plan['planner']} | {len(plan['segments'])} shots | {total:.1f}s | "
        f"{plan['aspect']} | grade: {plan['grade']}")
    if plan.get("reasoning"):
        log(f"  idea: {plan['reasoning']}")

    out = Path(args.output).expanduser()
    plan_path = Path(args.plan_out) if args.plan_out else out.with_suffix(".plan.json")
    plan_path.parent.mkdir(parents=True, exist_ok=True)
    plan_path.write_text(json.dumps(plan, indent=2))
    log(f"  plan saved to {plan_path} (edit it and run `driftcut render {plan_path}` to tweak)")
    if args.plan_only:
        return
    log("Rendering...")
    render(plan, clips, out, music_path, args.music_start, args.fps, args.smooth_slowmo, args.keep_temp, log=log)
    _maybe_loop(args, out)


def cmd_render(args) -> None:
    require_ffmpeg()
    plan = json.loads(Path(args.plan).read_text())
    clips = {cid: probe(Path(p), cid) for cid, p in plan["sources"].items()}
    out = Path(args.output) if args.output else Path(args.plan).with_name(Path(args.plan).name.replace(".plan.json", "") + ".mp4")
    render(plan, clips, out, plan.get("music"), plan.get("music_start", 0.0), args.fps, args.smooth_slowmo, log=log)
    _maybe_loop(args, out)


def cmd_auto(args) -> None:
    """Fully automatic house-style edit with shot vetting and a self-check."""
    from .house import check_plan, plan_house
    from .presets import PRESETS
    from .review import review
    from .vision import label_offline, label_with_claude, load_labels, make_windows, save_labels, strip

    require_ffmpeg()
    cfg = dict(PRESETS[args.preset])
    for k in ("duration", "bpm", "aspect", "grade"):
        if getattr(args, k) is not None:
            cfg[k] = getattr(args, k)
    if args.sound:
        cfg["mute"] = False
    if cfg.get("loop") and not args.no_loop:
        args.loop = True
        args.loop_bpm = args.loop_bpm or cfg["bpm"]
    clips = load_clips(args.inputs)
    log(f"Found {len(clips)} clip(s). Analysing footage...")
    analyses, _ = do_analyze(clips)
    beat = 60 / cfg["bpm"]
    windows = make_windows(analyses, length=2 * beat)
    sources = {cid: c.path for cid, c in clips.items()}
    out = Path(args.output).expanduser()
    out.parent.mkdir(parents=True, exist_ok=True)
    labels_path = Path(args.labels) if args.labels else out.with_suffix(".labels.json")
    log(f"Vetting {len(windows)} candidate shots...")
    if labels_path.exists():
        log(f"  loaded {load_labels(labels_path, windows)} labels from {labels_path}")
    todo = [w for w in windows if w.source == "none"]
    if todo and not args.no_ai:
        try:
            if not label_with_claude(todo, sources, model=args.model, log=log):
                log("  (no Anthropic credentials - using offline checks: crashes/people are NOT detected)")
        except Exception as e:  # noqa: BLE001
            log(f"  (Claude vision failed: {e}; using offline checks)")
    label_offline(windows, {a.info.id: a for a in analyses}, sources)
    save_labels(labels_path, windows)
    log(f"  labels saved to {labels_path} (edit by hand and re-run with --labels to override)")
    if args.strips:
        d = Path(args.strips); d.mkdir(parents=True, exist_ok=True)
        for w in windows:
            (d / f"{w.id}.jpg").write_bytes(strip(sources[w.clip], w.start, w.end, label=f"{w.id} {w.start:.1f}s"))
        log(f"  shot strips written to {d}")
    usable = [w for w in windows if w.usable]
    log(f"  {len(usable)}/{len(windows)} shots usable; sections: "
        + ", ".join(sorted({w.section for w in usable})))
    if args.plan_only and args.strips:
        return

    banned: set[str] = set()
    for attempt in range(1 + (0 if args.no_review else args.review_rounds)):
        plan = plan_house(windows, cfg["duration"], cfg["bpm"], cfg["slowmo"], cfg["aspect"], cfg["grade"],
                          cfg["mute"], banned)
        problems = check_plan(plan, windows)
        for p in problems:
            log(f"  rule warning: {p}")
        plan["sources"] = sources
        plan["music"] = None
        plan["music_start"] = 0.0
        plan["prompt"] = f"auto ({args.preset})"
        total = sum((s["end"] - s["start"]) / s["speed"] for s in plan["segments"])
        log(f"Plan: {len(plan['segments'])} shots, {total:.1f}s, sections: "
            + " > ".join(s["section"] for s in plan["segments"]))
        plan_path = out.with_suffix(".plan.json")
        plan_path.write_text(json.dumps(plan, indent=2))
        if args.plan_only:
            return
        log("Rendering...")
        render(plan, clips, out, None, 0.0, cfg["fps"], False, log=log)
        if args.no_review:
            break
        result = review(out, plan, model=args.model, log=log)
        if not result or not result["shots"]:
            break
        by_id = {w.id: w for w in windows}
        for f in result["shots"]:
            if not 1 <= f["shot"] <= len(plan["segments"]):
                continue
            w = by_id[plan["segments"][f["shot"] - 1]["window"]]
            if f["fix"] == "trim_top":
                w.trim_top = min(0.35, (w.trim_top or 0.1) + 0.1)
            else:
                banned.add(w.id)
            log(f"  fixing shot {f['shot']}: {f['problem']} -> {f['fix']}")
        save_labels(labels_path, windows)
    _maybe_loop(args, out)
    for extra in [a for a in (args.also or "").split(",") if a]:
        plan2 = dict(plan, aspect=extra)
        out2 = out.with_name(out.stem + "_" + extra.replace(":", "x") + out.suffix)
        log(f"Rendering extra format {extra}...")
        render(plan2, clips, out2, None, 0.0, cfg["fps"], False, log=log)


def cmd_youtube(args) -> None:
    from .youtube import (analyse, apply_clip_labels, clip_ids, contact_sheets, ingest, plan_youtube,
                          render_youtube, thumbnails)
    require_ffmpeg()
    work = Path(args.work).expanduser()
    log("Ingesting clips (download -> 1080p working copy -> delete original)...")
    clips = clip_ids(ingest(args.inputs, work, log=log, workers=args.workers))
    if not clips:
        raise SystemExit("No clips ingested.")
    first, last = clips[min(clips)]["filmed"], clips[max(clips)]["filmed"]
    log(f"  {len(clips)} clips, filmed {first[:16]} -> {last[:16]}")
    (work / "clips.json").write_text(json.dumps(clips, indent=1))
    if args.ingest_only:
        return
    if args.sheets:
        log(f"  contact sheets in {contact_sheets(clips, work)}")
    log("Analysing footage...")
    windows = analyse(clips, work, log=log)
    labels = Path(args.labels) if args.labels else work / "clip_labels.json"
    if labels.exists():
        apply_clip_labels(windows, labels)
        log(f"  applied hand labels from {labels}")
    else:
        log("  (no clip labels: shaky/pocket shots are only caught by the offline checks)")
    plan = plan_youtube(clips, windows, minutes=args.minutes, title=args.title)
    plan_path = work / "youtube.plan.json"
    plan_path.write_text(json.dumps(plan, indent=1))
    log(f"Plan: {len(plan['segments'])} segments, {plan['total'] / 60:.1f} min, chapters: " + " | ".join(plan["chapters"]))
    if args.plan_only:
        return
    out = Path(args.output).expanduser()
    out.parent.mkdir(parents=True, exist_ok=True)
    log("Rendering (this takes a while for a long video)...")
    render_youtube(plan, out, log=log)
    for p in thumbnails(plan, windows, out.parent / (out.stem + "_thumbnails")):
        log(f"  thumbnail: {p}")


def cmd_loop(args) -> None:
    from .loop import make_loop
    require_ffmpeg()
    out = args.output or str(Path(args.input).with_name(Path(args.input).stem + "_loop.mp4"))
    rep = make_loop(args.input, out, search=args.search, xfade=args.xfade, bpm=args.bpm, log=log)
    log(f"  done: {out} ({rep['loop_length']:.1f}s" + (f", {rep['bars']} bars" if "bars" in rep else "") + ")")


def _maybe_loop(args, out: Path) -> None:
    if getattr(args, "loop", False):
        from .loop import make_loop
        log("Making it a seamless loop...")
        tmp = out.with_name(out.stem + "_preloop" + out.suffix)
        out.replace(tmp)
        make_loop(str(tmp), str(out), search=4.0, bpm=getattr(args, "loop_bpm", None), log=log)
        tmp.unlink(missing_ok=True)


def cmd_beat(args) -> None:
    from .beatmaker import make_beat, save_wav
    save_wav(args.output, make_beat(args.bpm, args.bars, tape_stop=not args.no_tape_stop))
    log(f"  wrote {args.output} ({args.bars * 4 * 60 / args.bpm:.1f}s @ {args.bpm:g} BPM)")


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(prog="driftcut", description="AI auto-editor for RC drift footage")
    ap.add_argument("--version", action="version", version=__version__)
    sub = ap.add_subparsers(dest="cmd", required=True)

    e = sub.add_parser("edit", help="analyse clips, plan an edit from a prompt, render it")
    e.add_argument("inputs", nargs="+", help="video files and/or folders")
    e.add_argument("-p", "--prompt", default="30 second hype drift edit, best moments, slow-mo on the best drift")
    e.add_argument("-m", "--music", help="soundtrack (mp3/wav/m4a...)")
    e.add_argument("--music-start", type=float, default=0.0, help="start the song at this many seconds")
    e.add_argument("-o", "--output", default="driftcut_edit.mp4")
    e.add_argument("--aspect", choices=["16:9", "9:16", "1:1", "4:5"], help="override aspect ratio")
    e.add_argument("--fps", type=int, help="output fps (default 60 if all clips are 50fps+, else 30)")
    e.add_argument("--no-ai", action="store_true", help="skip Claude, use the built-in heuristic editor")
    e.add_argument("--model", default="claude-opus-5-5")
    e.add_argument("--plan-only", action="store_true", help="write the plan JSON but don't render")
    e.add_argument("--plan-out", help="where to save the plan JSON")
    e.add_argument("--smooth-slowmo", action="store_true", help="motion-interpolated slow-mo (slow to render)")
    e.add_argument("--keep-temp", action="store_true")
    e.add_argument("--loop", action="store_true", help="make the result a seamless loop (Instagram)")
    e.add_argument("--loop-bpm", type=float, help="with --loop: make the loop a whole number of bars at this BPM")
    e.set_defaults(func=cmd_edit)

    a = sub.add_parser("analyze", help="list the most action-packed moments in your clips")
    a.add_argument("inputs", nargs="+")
    a.add_argument("--top", type=int, default=20)
    a.add_argument("--json", action="store_true")
    a.set_defaults(func=cmd_analyze)

    r = sub.add_parser("render", help="render a (hand-edited) plan JSON")
    r.add_argument("plan")
    r.add_argument("-o", "--output")
    r.add_argument("--fps", type=int)
    r.add_argument("--smooth-slowmo", action="store_true")
    r.add_argument("--loop", action="store_true", help="make the result a seamless loop (Instagram)")
    r.add_argument("--loop-bpm", type=float, help="with --loop: make the loop a whole number of bars at this BPM")
    r.set_defaults(func=cmd_render)

    au = sub.add_parser("auto", help="fully automatic house-style edit: vet shots, plan, render, self-check")
    au.add_argument("inputs", nargs="+", help="video files, folders or Google Drive file links")
    au.add_argument("-o", "--output", default="driftcut_auto.mp4")
    au.add_argument("--preset", default="house", choices=["house", "house-sound"])
    au.add_argument("--duration", type=float, help="target length in seconds")
    au.add_argument("--bpm", type=float, help="cut rhythm (default 88)")
    au.add_argument("--aspect", choices=["16:9", "9:16", "1:1", "4:5"])
    au.add_argument("--grade", choices=["none", "natural", "punchy", "cinematic", "gritty", "neon_night", "black_white", "vintage"])
    au.add_argument("--sound", action="store_true", help="keep the engine sound (default: muted)")
    au.add_argument("--also", help="extra formats to render, e.g. 4:5,16:9")
    au.add_argument("--labels", help="shot labels JSON to reuse/override (default: <output>.labels.json)")
    au.add_argument("--strips", help="write a frame strip per candidate shot to this folder (for checking by eye)")
    au.add_argument("--plan-only", action="store_true")
    au.add_argument("--no-ai", action="store_true", help="don't call Claude (offline checks only)")
    au.add_argument("--no-review", action="store_true", help="skip the final self-check")
    au.add_argument("--review-rounds", type=int, default=2)
    au.add_argument("--model", default="claude-opus-5-5")
    au.add_argument("--loop", action="store_true", help="make the result a seamless loop (on by default in house style)")
    au.add_argument("--no-loop", action="store_true", help="don't make it a seamless loop")
    au.add_argument("--loop-bpm", type=float, help="with --loop: make the loop a whole number of bars at this BPM")
    au.set_defaults(func=cmd_auto)

    lp = sub.add_parser("loop", help="turn a finished video into a seamless Instagram loop")
    lp.add_argument("input")
    lp.add_argument("-o", "--output")
    lp.add_argument("--bpm", type=float, help="make the loop a whole number of bars at this BPM")
    lp.add_argument("--xfade", type=float, default=0.4, help="crossfade length at the seam (seconds)")
    lp.add_argument("--search", type=float, default=4.0, help="how far from each end to look for the best seam")
    lp.set_defaults(func=cmd_loop)

    yt = sub.add_parser("youtube", help="long-form chronological YouTube vlog edit from many clips")
    yt.add_argument("inputs", nargs="+", help="Google Drive folder link(s), file links, or local folders")
    yt.add_argument("-o", "--output", default="youtube_edit.mp4")
    yt.add_argument("--work", default="driftcut_youtube_work", help="work folder (resumable)")
    yt.add_argument("--minutes", type=float, default=15)
    yt.add_argument("--title", default="")
    yt.add_argument("--labels", help="per-clip labels JSON (default: <work>/clip_labels.json)")
    yt.add_argument("--sheets", action="store_true", help="write a contact sheet per clip for checking by eye")
    yt.add_argument("--workers", type=int, default=2)
    yt.add_argument("--ingest-only", action="store_true")
    yt.add_argument("--plan-only", action="store_true")
    yt.set_defaults(func=cmd_youtube)

    b = sub.add_parser("beat", help="generate an original royalty-free boom bap beat (wav)")
    b.add_argument("-o", "--output", default="beat.wav")
    b.add_argument("--bpm", type=float, default=88)
    b.add_argument("--bars", type=int, default=11, help="11 bars at 88 BPM = 30s")
    b.add_argument("--no-tape-stop", action="store_true")
    b.set_defaults(func=cmd_beat)

    args = ap.parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
