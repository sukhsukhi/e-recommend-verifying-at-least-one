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
    paths: list[Path] = []
    for i in inputs:
        p = Path(i).expanduser()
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


def cmd_render(args) -> None:
    require_ffmpeg()
    plan = json.loads(Path(args.plan).read_text())
    clips = {cid: probe(Path(p), cid) for cid, p in plan["sources"].items()}
    out = Path(args.output) if args.output else Path(args.plan).with_name(Path(args.plan).name.replace(".plan.json", "") + ".mp4")
    render(plan, clips, out, plan.get("music"), plan.get("music_start", 0.0), args.fps, args.smooth_slowmo, log=log)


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
    r.set_defaults(func=cmd_render)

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
