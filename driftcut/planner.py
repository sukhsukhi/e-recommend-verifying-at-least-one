"""Turn a natural-language prompt + footage analysis into an edit plan (EDL).

Uses Claude when ANTHROPIC_API_KEY (or another Anthropic credential) is available,
otherwise falls back to a keyword-driven heuristic editor so the tool always works offline.
"""
from __future__ import annotations

import json
import os
import re

GRADES = ["none", "punchy", "cinematic", "neon_night", "black_white", "vintage", "gritty", "natural", "clean", "neutral_pop"]
ASPECTS = ["16:9", "9:16", "1:1", "4:5"]
EFFECTS = ["none", "flash", "zoom_punch", "shake"]

PLAN_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["title", "aspect", "grade", "beat_sync", "music_volume", "original_audio_volume",
                 "outro_text", "segments", "reasoning"],
    "properties": {
        "reasoning": {"type": "string", "description": "One short paragraph: the edit's story/structure."},
        "title": {"type": "string", "description": "Title card text over the first shot, or empty string."},
        "outro_text": {"type": "string", "description": "Text over the last shot (e.g. @handle), or empty."},
        "aspect": {"type": "string", "enum": ASPECTS},
        "grade": {"type": "string", "enum": GRADES},
        "beat_sync": {"type": "boolean"},
        "music_volume": {"type": "number", "description": "0..1"},
        "original_audio_volume": {"type": "number", "description": "0..1 (engine / tyre sound from clips)"},
        "segments": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["clip", "start", "end", "speed", "effect"],
                "properties": {
                    "clip": {"type": "string", "description": "clip id, e.g. c01"},
                    "start": {"type": "number", "description": "source seconds"},
                    "end": {"type": "number", "description": "source seconds"},
                    "speed": {"type": "number", "description": "0.25..2.0; <1 is slow motion"},
                    "effect": {"type": "string", "enum": EFFECTS},
                },
            },
        },
    },
}

SYSTEM = """You are a professional action-sports video editor who specialises in RC drift car content \
(1:10 scale drift chassis, tandem runs, smoke, counter-steer, wall taps, transitions between corners).

You receive JSON describing the user's footage: every clip with an action timeline (0-1 score per 2 seconds, \
from motion + engine/tyre sound) and a ranked list of candidate highlight moments with exact timestamps. \
Some clips are already-edited montages, so they contain several shots; candidate moments never straddle a cut.

Build an edit plan that follows the user's prompt. Editing principles for drift edits:
- Open strong: a hook in the first 2 seconds. End on the single best moment, optionally slowed down.
- Prefer high-score moments; avoid near-duplicate shots back to back; alternate clips for variety.
- Cuts should be 0.8-3s for hype edits, 2-6s for cinematic/chill edits. Slow-mo (0.4-0.6) on the money shot \
  (big angle, tandem, wall tap) is great, but don't overuse it.
- 'flash' = white flash on the cut (use on beat drops), 'zoom_punch' = quick punch-in, 'shake' = impact shake. Use sparingly.
- start/end MUST stay inside the clip duration. Output length = sum((end-start)/speed); hit the requested length \
  (default ~30s, or the music length if shorter).
- If music is supplied, set beat_sync true unless the user asks otherwise; music_volume ~0.9 and \
  original_audio_volume ~0.25 (engine sound under the music). Without music keep original audio at 1.0.
- Vertical (9:16) for TikTok/Reels/Shorts; 16:9 for YouTube unless told otherwise.
Return only the plan."""


def _client():
    try:
        import anthropic
    except ImportError:
        return None
    if not (os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN")):
        return None
    return anthropic.Anthropic()


def plan_with_claude(prompt: str, summary: dict, music: dict | None, model: str = "claude-opus-5-5") -> dict:
    client = _client()
    if client is None:
        raise RuntimeError("No Anthropic credentials")
    context = dict(summary)
    if music:
        context["music"] = {k: music[k] for k in ("duration", "tempo")}
        context["music"]["beat_energy_per_8_beats"] = [round(sum(music["beat_energy"][i:i + 8]) / 8, 2)
                                                       for i in range(0, len(music["beat_energy"]), 8)]
    user = f"FOOTAGE ANALYSIS:\n{json.dumps(context)}\n\nUSER'S EDIT REQUEST:\n{prompt}"
    with client.beta.messages.stream(
        model=model,
        max_tokens=32000,
        system=SYSTEM,
        thinking={"type": "adaptive"},
        output_config={"effort": "medium", "format": {"type": "json_schema", "schema": PLAN_SCHEMA}},
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        messages=[{"role": "user", "content": user}],
    ) as stream:
        resp = stream.get_final_message()
    if resp.stop_reason == "refusal":
        raise RuntimeError("Claude declined to plan this edit")
    if resp.stop_reason == "max_tokens":
        raise RuntimeError("Claude's plan was cut off (max_tokens)")
    text = next(b.text for b in resp.content if b.type == "text")
    return json.loads(text)


# ---------------------------------------------------------------- heuristic fallback

def _duration_from_prompt(p: str) -> float | None:
    m = re.search(r"(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds)\b", p)
    if m:
        return float(m.group(1))
    m = re.search(r"(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes)\b", p)
    if m:
        return float(m.group(1)) * 60
    return None


def plan_heuristic(prompt: str, summary: dict, music: dict | None) -> dict:
    p = prompt.lower()
    clips = {c["id"]: c for c in summary["clips"]}
    moments = list(summary["candidate_moments"])

    aspect = "16:9"
    if any(k in p for k in ("tiktok", "reel", "short", "vertical", "9:16", "portrait", "story")):
        aspect = "9:16"
    elif any(k in p for k in ("square", "1:1")):
        aspect = "1:1"
    elif "4:5" in p:
        aspect = "4:5"

    grade = "punchy"
    for key, g in (("cinematic", "cinematic"), ("film", "cinematic"), ("night", "neon_night"), ("neon", "neon_night"),
                   ("black and white", "black_white"), ("b&w", "black_white"), ("vintage", "vintage"),
                   ("retro", "vintage"), ("gritty", "gritty"), ("boom bap", "gritty"), ("raw", "gritty"), ("vhs", "vintage"), ("no grade", "none"), ("natural", "natural")):
        if key in p:
            grade = g
            break

    slowmo = any(k in p for k in ("slow mo", "slow-mo", "slowmo", "slow motion"))
    p_no_sm = re.sub(r"slow[\s-]?mo(tion)?", "", p)
    hype = any(k in p_no_sm for k in ("hype", "fast", "aggressive", "energetic", "quick", "insane", "crazy", "tiktok"))
    chill = not hype and any(k in p_no_sm for k in ("chill", "cinematic", "slow", "smooth", "calm", "relax"))
    hype = hype or not chill

    target = _duration_from_prompt(p)
    if target is None:
        target = 15 if aspect == "9:16" else 30
    if music:
        target = min(target, music["duration"])

    beat = 60 / music["tempo"] if music else 0.5
    shot_len = (2 * beat if beat >= 0.4 else 4 * beat) if hype and not chill else 6 * beat
    shot_len = min(max(shot_len, 0.8), 5.0)

    # cut every moment into shot-sized pieces: first one centred on the peak, then the rest of the moment
    pieces = []
    for m in moments:
        dur = clips[m["clip"]]["duration"]
        length = min(shot_len, m["end"] - m["start"])
        start = min(max(m["peak"] - length / 2, m["start"]), m["end"] - length)
        start = max(0.0, min(start, dur - length))
        pieces.append({"clip": m["clip"], "start": round(start, 2), "end": round(start + length, 2),
                       "score": m["score"]})
        # extra pieces from the remainder of long moments (slightly lower priority)
        for a, b in ((m["start"], start), (start + length, m["end"])):
            t = a
            while b - t >= max(0.8, 0.75 * shot_len):
                ln = min(shot_len, b - t)
                pieces.append({"clip": m["clip"], "start": round(t, 2), "end": round(t + ln, 2),
                               "score": m["score"] * 0.85})
                t += ln
    pieces.sort(key=lambda x: -x["score"])

    # pick best pieces until we fill the target, then arrange for a build-up
    base_speed = 0.75 if chill else 1.0
    chosen, total = [], 0.0
    for pc in pieces:
        if total >= target:
            break
        chosen.append(pc)
        # the best piece becomes the (slow-mo) finale, so count it at half speed
        total += (pc["end"] - pc["start"]) / (0.5 if len(chosen) == 1 else base_speed)
    if not chosen:
        raise RuntimeError("No usable moments found in the footage.")

    best = chosen[0]
    rest = chosen[1:]
    if "chronological" in p or "in order" in p:
        order = sorted(chosen, key=lambda x: (x["clip"], x["start"]))
    else:
        hook = rest[:1]
        middle = sorted(rest[1:], key=lambda x: x["score"])  # build intensity
        # avoid the same clip twice in a row
        arranged = []
        while middle:
            pick = next((i for i, x in enumerate(middle) if not arranged or x["clip"] != arranged[-1]["clip"]), 0)
            arranged.append(middle.pop(pick))
        order = hook + arranged + [best]

    segments = []
    for i, pc in enumerate(order):
        is_last = i == len(order) - 1
        speed = 0.5 if (is_last and (slowmo or not chill)) else base_speed
        effect = "none"
        if hype and i > 0 and i % 4 == 0:
            effect = "flash"
        if is_last and hype:
            effect = "zoom_punch"
        segments.append({"clip": pc["clip"], "start": pc["start"], "end": pc["end"], "speed": speed, "effect": effect})

    # trim the overshoot off the longest non-final shots so we land on the target length
    over = sum((x["end"] - x["start"]) / x["speed"] for x in segments) - target
    for x in sorted(segments[:-1], key=lambda x: -(x["end"] - x["start"])):
        if over <= 0.05:
            break
        cut = min(over * x["speed"], (x["end"] - x["start"]) - 0.6)
        if cut > 0:
            x["end"] = round(x["end"] - cut, 2)
            over -= cut / x["speed"]

    title = ""
    m = re.search(r"(?:title|called|named|caption)\s*[:\-]?\s*[\"“']([^\"”']+)[\"”']", prompt, re.I)
    if m:
        title = m.group(1)
    outro = ""
    m = re.search(r"(@[\w.]+)", prompt)
    if m:
        outro = m.group(1)

    return {
        "reasoning": "Heuristic edit: strongest moments, hook first, building intensity, best shot last"
                     + (" in slow motion" if segments[-1]["speed"] < 1 else "") + ".",
        "title": title, "outro_text": outro, "aspect": aspect, "grade": grade,
        "beat_sync": bool(music) and "no beat" not in p,
        "music_volume": 0.9 if music else 0.0,
        "original_audio_volume": 0.25 if music else 1.0,
        "segments": segments,
    }


def make_plan(prompt: str, summary: dict, music: dict | None, use_ai: bool = True,
              model: str = "claude-opus-5-5", log=print) -> dict:
    if use_ai:
        try:
            plan = plan_with_claude(prompt, summary, music, model)
            plan["planner"] = "claude"
            return validate(plan, summary)
        except Exception as e:  # noqa: BLE001 - always fall back to something that works
            log(f"  (AI planner unavailable: {e}; using built-in heuristic editor)")
    plan = plan_heuristic(prompt, summary, music)
    plan["planner"] = "heuristic"
    return validate(plan, summary)


def validate(plan: dict, summary: dict) -> dict:
    clips = {c["id"]: c for c in summary["clips"]}
    segs = []
    for s in plan.get("segments", []):
        c = clips.get(s.get("clip"))
        if not c:
            continue
        start = max(0.0, float(s["start"]))
        end = min(float(s["end"]), c["duration"] - 0.05)
        if end - start < 0.2:
            continue
        segs.append({"clip": s["clip"], "start": round(start, 3), "end": round(end, 3),
                     "speed": min(max(float(s.get("speed", 1)), 0.25), 2.0),
                     "effect": s.get("effect") if s.get("effect") in EFFECTS else "none",
                     **({"trim_top": min(max(float(s["trim_top"]), 0), 0.4)} if s.get("trim_top") else {})})
    if not segs:
        raise RuntimeError("Plan contained no valid segments")
    plan["segments"] = segs
    plan["aspect"] = plan.get("aspect") if plan.get("aspect") in ASPECTS else "16:9"
    plan["grade"] = plan.get("grade") if plan.get("grade") in GRADES else "punchy"
    plan["music_volume"] = min(max(float(plan.get("music_volume", 0.9)), 0), 1)
    plan["original_audio_volume"] = min(max(float(plan.get("original_audio_volume", 1)), 0), 1)
    return plan
