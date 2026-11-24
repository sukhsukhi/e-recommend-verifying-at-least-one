"""Self-check: look at the finished edit like an editor would, and flag shots to fix."""
from __future__ import annotations

import base64
import json
from pathlib import Path

from .media import run
from .vision import _client

REVIEW_SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["overall", "shots"],
    "properties": {
        "overall": {"type": "string"},
        "shots": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["shot", "problem", "fix"],
            "properties": {
                "shot": {"type": "integer", "description": "1-based shot number"},
                "problem": {"type": "string", "enum": ["crash", "contact", "people", "obstruction", "empty_frame",
                                                        "car_far", "too_dark", "washed_out", "repetitive", "other"]},
                "fix": {"type": "string", "enum": ["replace", "trim_top"]},
            }}},
    },
}

REVIEW_SYSTEM = """You are the final quality check on a short vertical RC drift edit (1/10 scale RC cars) for \
Instagram Reels. Each image row is one shot of the finished video: 3 frames (start, middle, end). Flag only real \
problems: crashes, cars touching, people/feet in frame, the car blocked or missing, the car tiny/far, \
too dark or washed-out picture, or a shot that looks nearly identical to the one before it. Use fix=trim_top only \
when feet/people are confined to the top edge; otherwise replace. If everything is good, return an empty shots list."""


def contact_sheet(video: Path, plan: dict, out: Path) -> Path:
    """One row per shot: 3 frames from that shot of the rendered video."""
    rows, t = [], 0.0
    work = out.parent
    for i, s in enumerate(plan["segments"]):
        d = (s["end"] - s["start"]) / s["speed"]
        row = work / f"_row{i:03d}.jpg"
        times = [t + d * f for f in (0.1, 0.5, 0.9)]
        sel = "+".join(f"eq(n\\,{int(x * 30)})" for x in times)
        run(["ffmpeg", "-v", "error", "-y", "-i", str(video), "-vf",
             f"select='{sel}',scale=-2:420,tile=3x1", "-frames:v", "1", "-vsync", "0", str(row)])
        rows.append(row)
        t += d
    inputs = []
    for r in rows:
        inputs += ["-i", str(r)]
    run(["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", f"vstack={len(rows)}" if len(rows) > 1 else "null",
         str(out)])
    for r in rows:
        r.unlink(missing_ok=True)
    return out


def review(video: Path, plan: dict, model: str = "claude-opus-5-5", log=print) -> dict | None:
    sheet = contact_sheet(video, plan, video.with_suffix(".review.jpg"))
    log(f"  review sheet: {sheet}")
    client = _client()
    if client is None:
        log("  (no Anthropic credentials - skipping the automatic review; check the sheet by eye)")
        return None
    img = base64.b64encode(sheet.read_bytes()).decode()
    with client.beta.messages.stream(
        model=model, max_tokens=16000, system=REVIEW_SYSTEM, thinking={"type": "adaptive"},
        output_config={"effort": "medium", "format": {"type": "json_schema", "schema": REVIEW_SCHEMA}},
        betas=["server-side-fallback-2026-07-01"], fallbacks="default",
        messages=[{"role": "user", "content": [
            {"type": "text", "text": f"The edit has {len(plan['segments'])} shots, one per row, top to bottom."},
            {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": img}}]}],
    ) as stream:
        resp = stream.get_final_message()
    if resp.stop_reason in ("refusal", "max_tokens"):
        return None
    result = json.loads(next(x.text for x in resp.content if x.type == "text"))
    log(f"  review: {result['overall']}")
    return result
