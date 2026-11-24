"""Shot vetting: split clips into beat-length windows and label each one.

Labels per window:
  usable      - False for crashes, contact, spins, wall hits, people/feet, blocked view, empty frame, heavy blur
  issues      - which of those problems were seen
  closeness   - 0-10, how big/close the car is in frame (close = exciting)
  smoothness  - 0-10, how clean and flowing the drift is
  section     - short consistent name for the part of the track (ESSES, ISLAND, ...)
  trim_top    - fraction to crop off the top edge to remove feet/spectators (0 if not needed)

Sources of labels, in order of preference:
  1. a labels JSON file (hand-checked or saved from an earlier run)
  2. Claude vision (needs ANTHROPIC_API_KEY)
  3. offline fallback: colour-histogram clustering for sections, motion for closeness, no crash detection
"""
from __future__ import annotations

import base64
import json
import os
from dataclasses import dataclass, asdict, field
from pathlib import Path

import numpy as np

from .analyze import ClipAnalysis, WIN
from .media import run

ISSUES = ["crash", "contact", "spin", "wall_hit", "people", "obstruction", "empty_frame", "car_far", "blur"]
HARD_ISSUES = {"crash", "contact", "spin", "wall_hit", "people", "obstruction", "empty_frame"}


@dataclass
class Window:
    id: str
    clip: str
    start: float
    end: float
    action: float = 0.0
    usable: bool = True
    issues: list[str] = field(default_factory=list)
    closeness: float = 5.0
    smoothness: float = 5.0
    section: str = "UNKNOWN"
    trim_top: float = 0.0
    source: str = "none"

    def score(self) -> float:
        return 0.5 * self.closeness + 0.3 * self.smoothness + 0.2 * 10 * self.action

    def to_dict(self) -> dict:
        d = asdict(self)
        for k in ("start", "end", "action", "closeness", "smoothness", "trim_top"):
            d[k] = round(d[k], 3)
        return d


def make_windows(analyses: list[ClipAnalysis], length: float, min_action: float = 0.08) -> list[Window]:
    out = []
    for a in analyses:
        t, k = 0.0, 0
        while t + length <= a.info.duration - 0.05:
            i0, i1 = int(t / WIN), max(int((t + length) / WIN), int(t / WIN) + 1)
            act = float(a.score[i0:i1].mean()) if a.score is not None else 0.5
            # skip windows that straddle a hard cut inside a pre-edited montage
            crosses = any(t < s < t + length for s, _ in a.shots[1:])
            if act >= min_action and not crosses:
                out.append(Window(f"{a.info.id}w{k:03d}", a.info.id, round(t, 3), round(t + length, 3), act))
            t += length
            k += 1
    return out


def strip(path: str, start: float, end: float, n: int = 4, height: int = 240, label: str = "") -> bytes:
    """n frames across the window, side by side, as JPEG bytes."""
    dur = end - start
    txt = ""
    if label:
        txt = (",drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf:"
               f"text='{label}':x=4:y=4:fontsize=16:fontcolor=yellow:box=1:boxcolor=black@0.7")
    vf = f"fps={n / dur:.4f},scale=-2:{height}{txt if Path('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf').exists() else ''},tile={n}x1"
    res = run(["ffmpeg", "-v", "error", "-ss", f"{start:.3f}", "-t", f"{dur:.3f}", "-i", path,
               "-vf", vf, "-frames:v", "1", "-q:v", "4", "-f", "mjpeg", "-"])
    return res.stdout


# ------------------------------------------------------------------ labels file

def load_labels(path: Path, windows: list[Window]) -> int:
    data = json.loads(path.read_text())
    by_id = {w["id"]: w for w in data.get("windows", data if isinstance(data, list) else [])}
    n = 0
    for w in windows:
        d = by_id.get(w.id)
        if d:
            for k in ("usable", "issues", "closeness", "smoothness", "section", "trim_top"):
                if k in d:
                    setattr(w, k, d[k])
            w.source = "labels"
            n += 1
    return n


def save_labels(path: Path, windows: list[Window]) -> None:
    path.write_text(json.dumps({"windows": [w.to_dict() for w in windows]}, indent=1))


# ------------------------------------------------------------------ Claude vision

VISION_SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["sections", "shots"],
    "properties": {
        "sections": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["name", "description"],
            "properties": {"name": {"type": "string"}, "description": {"type": "string"}}}},
        "shots": {"type": "array", "items": {
            "type": "object", "additionalProperties": False,
            "required": ["id", "usable", "issues", "closeness", "smoothness", "section", "trim_top"],
            "properties": {
                "id": {"type": "string"},
                "usable": {"type": "boolean"},
                "issues": {"type": "array", "items": {"type": "string", "enum": ISSUES}},
                "closeness": {"type": "number", "description": "0-10"},
                "smoothness": {"type": "number", "description": "0-10"},
                "section": {"type": "string", "description": "UPPERCASE name of the part of the track"},
                "trim_top": {"type": "number", "description": "0, or 0.1-0.3 to crop feet off the top"},
            }}},
    },
}

VISION_SYSTEM = """You vet footage for an RC drift edit (1/10 scale RC drift cars on an indoor track, filmed \
handheld on a phone). Each image is ONE candidate shot: 4 frames left-to-right across ~1.4 seconds.

For every shot decide:
- usable=false if ANY frame shows: a crash, two cars touching (contact), a spin-out, a car hitting a wall/barrier, \
people or feet in frame (unless trim_top removes them), an object blocking the car, an empty frame with no car, \
or heavy motion blur. List the problems in issues. A car far away is not unusable, just add car_far and low closeness.
- closeness 0-10: how large and close the drifting car(s) are (10 = filling the frame).
- smoothness 0-10: clean, flowing, committed drift angle and steady camera = high.
- section: a short UPPERCASE name for the part of the track the car is in (e.g. ESSES, ISLAND, KERBS, SHELF, \
HAIRPIN). Use the SAME name every time the same part of the track appears, judged by the barriers, kerbs, grass, \
props and walls. Reuse names from the known sections list.
- trim_top: if feet/people only appear in the top ~10-30% of the frame, give that fraction (and the shot may stay \
usable); otherwise 0.
Be strict: when in doubt about contact or a crash, mark it unusable."""


def _client():
    try:
        import anthropic
    except ImportError:
        return None
    if not (os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN")):
        return None
    return anthropic.Anthropic()


def label_with_claude(windows: list[Window], sources: dict[str, str], model: str = "claude-opus-5-5",
                      batch: int = 24, log=print) -> bool:
    client = _client()
    if client is None:
        return False
    known: dict[str, str] = {}
    by_id = {w.id: w for w in windows}
    for b in range(0, len(windows), batch):
        chunk = windows[b:b + batch]
        log(f"  Claude is checking shots {b + 1}-{b + len(chunk)} of {len(windows)}...")
        content = []
        if known:
            content.append({"type": "text", "text": "Known sections so far:\n" +
                            "\n".join(f"- {k}: {v}" for k, v in known.items())})
        for w in chunk:
            img = base64.b64encode(strip(sources[w.clip], w.start, w.end)).decode()
            content.append({"type": "text", "text": f"Shot {w.id}:"})
            content.append({"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": img}})
        content.append({"type": "text", "text": "Label every shot above."})
        with client.beta.messages.stream(
            model=model, max_tokens=32000, system=VISION_SYSTEM,
            thinking={"type": "adaptive"},
            output_config={"effort": "medium", "format": {"type": "json_schema", "schema": VISION_SCHEMA}},
            betas=["server-side-fallback-2026-07-01"], fallbacks="default",
            messages=[{"role": "user", "content": content}],
        ) as stream:
            resp = stream.get_final_message()
        if resp.stop_reason in ("refusal", "max_tokens"):
            log(f"  (vision batch stopped: {resp.stop_reason}; those shots keep offline labels)")
            continue
        data = json.loads(next(x.text for x in resp.content if x.type == "text"))
        for s in data["sections"]:
            known.setdefault(s["name"].upper(), s["description"])
        for s in data["shots"]:
            w = by_id.get(s["id"])
            if not w:
                continue
            w.usable = bool(s["usable"]) and not (set(s["issues"]) & HARD_ISSUES and s["trim_top"] <= 0)
            w.issues = list(s["issues"])
            w.closeness = float(min(max(s["closeness"], 0), 10))
            w.smoothness = float(min(max(s["smoothness"], 0), 10))
            w.section = s["section"].upper() or "UNKNOWN"
            w.trim_top = float(min(max(s["trim_top"], 0), 0.35))
            w.source = "claude"
    return True


# ------------------------------------------------------------------ offline fallback

def _hist(path: str, t: float) -> np.ndarray:
    res = run(["ffmpeg", "-v", "error", "-ss", f"{t:.3f}", "-i", path, "-frames:v", "1",
               "-vf", "scale=64:64,format=rgb24", "-f", "rawvideo", "-"])
    px = np.frombuffer(res.stdout, dtype=np.uint8).reshape(-1, 3) // 64  # 4 levels per channel
    h = np.bincount(px[:, 0] * 16 + px[:, 1] * 4 + px[:, 2], minlength=64).astype(np.float32)
    return h / (np.linalg.norm(h) + 1e-9)


def label_offline(windows: list[Window], analyses: dict[str, ClipAnalysis], sources: dict[str, str],
                  threshold: float = 0.85) -> None:
    """Group windows into 'sections' by background colour, and estimate closeness from motion."""
    centroids: list[np.ndarray] = []
    for w in windows:
        if w.source != "none":
            continue
        h = _hist(sources[w.clip], (w.start + w.end) / 2)
        sims = [float(h @ c) for c in centroids]
        if sims and max(sims) >= threshold:
            k = int(np.argmax(sims))
            centroids[k] = (centroids[k] + h) / np.linalg.norm(centroids[k] + h)
        else:
            centroids.append(h)
            k = len(centroids) - 1
        w.section = f"AREA{k + 1}"
        a = analyses[w.clip]
        i0, i1 = int(w.start / WIN), max(int(w.end / WIN), int(w.start / WIN) + 1)
        w.closeness = float(np.clip(a.motion[i0:i1].mean() / (np.percentile(a.motion, 95) + 1e-6) * 8, 0, 10))
        w.smoothness = 5.0
        w.usable = float(a.brightness[i0:i1].mean()) > 18
        w.source = "offline"
