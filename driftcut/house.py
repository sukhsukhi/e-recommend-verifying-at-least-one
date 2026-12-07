"""House-style planner: turns vetted windows into an edit that follows the rules:

- only usable shots (no crashes, contact, people, blocked views)
- never the same track section twice in a row
- never two shots from the same moment (same clip, overlapping/adjacent time)
- open on a strong, close shot; slow-mo on the closest passes; end on the best one in slow-mo
- every shot is a whole number of beats, total length ~ target
"""
from __future__ import annotations

from .vision import Window

NEIGHBOUR_GAP = 2.0  # seconds: shots next to each other in the edit must be this far apart in the same clip
MIN_GAP = 1.0  # seconds: shots from the same clip must be at least this far apart in source time


def _clash(a: Window, b: Window, gap: float | None = None) -> bool:
    g = MIN_GAP if gap is None else gap
    return a.clip == b.clip and a.start < b.end + g - 1e-6 and b.start < a.end + g - 1e-6


def _near(a, b) -> bool:
    """True if two windows are (almost) the same continuous moment - they shouldn't be back to back."""
    return a is not None and b is not None and a.clip == b.clip and \
        a.start < b.end + NEIGHBOUR_GAP and b.start < a.end + NEIGHBOUR_GAP


def _spread(slots: list[dict]) -> None:
    """Re-order the normal-speed shots: strongest first, then alternate strong/weaker so the
    energy is spread through the edit - while keeping the no-same-section-twice rule."""
    idx = [i for i, s in enumerate(slots) if s["kind"] == "normal" and s.get("win")]
    if len(idx) < 3:
        return
    shots = sorted((slots[i]["win"] for i in idx), key=lambda w: -w.score())
    strong, weak = shots[: (len(shots) + 1) // 2], shots[(len(shots) + 1) // 2:]
    fixed = {i: s.get("win") for i, s in enumerate(slots) if i not in idx}

    def place(pos: int, strong: list, weak: list, out: dict) -> bool:
        if pos == len(idx):
            return True
        i = idx[pos]
        prev = out.get(i - 1, fixed.get(i - 1))
        nxt = fixed.get(i + 1)
        want_strong = pos % 2 == 0
        queues = (strong, weak) if want_strong else (weak, strong)
        for q in queues:
            for w in list(q):
                if ((prev is None or prev.section != w.section) and (nxt is None or nxt.section != w.section)
                        and not _near(prev, w) and not _near(w, nxt)):
                    q.remove(w); out[i] = w
                    if place(pos + 1, strong, weak, out):
                        return True
                    q.append(w); del out[i]
                    q.sort(key=lambda x: -x.score())
        return False

    out: dict = {}
    import sys
    sys.setrecursionlimit(10000)
    if place(0, strong, weak, out):
        for i, w in out.items():
            slots[i]["win"] = w


def plan_house(windows: list[Window], duration: float, bpm: float, slowmo: bool = True,
               aspect: str = "9:16", grade: str = "natural", mute: bool = True, banned: set[str] | None = None) -> dict:
    """Try strict spacing first; if clean footage runs short, allow neighbouring moments (never overlapping)."""
    global MIN_GAP
    best = None
    for gap in (1.0, 0.0):
        MIN_GAP = gap
        try:
            plan = _plan(windows, duration, bpm, slowmo, aspect, grade, mute, banned)
        finally:
            MIN_GAP = 1.0
        total = sum((g["end"] - g["start"]) / g["speed"] for g in plan["segments"])
        if best is None or total > best[0] + 0.1:
            best = (total, plan)
        if total >= 0.8 * duration:  # clean + varied beats padded-out: accept a slightly shorter edit
            break
    return best[1]


def _plan(windows, duration, bpm, slowmo, aspect, grade, mute, banned) -> dict:
    beat = 60 / bpm
    banned = banned or set()
    pool = [w for w in windows if w.usable and w.id not in banned]
    if len(pool) < 3:
        raise RuntimeError(f"Only {len(pool)} usable shots found - need more clean footage.")
    win_len = pool[0].end - pool[0].start
    shot_beats = max(1, round(win_len / beat))  # beats per normal-speed window

    total_beats = max(8, int(round(duration / beat / 2)) * 2)
    slots: list[dict] = []
    if slowmo:
        n_slow = 0  # owner: one short slow-mo moment only (the finale)
        finale_beats = 2 * shot_beats
        middle = total_beats - finale_beats - n_slow * 2 * shot_beats
        n_normal = max(2, middle // shot_beats)
        positions = [int(n_normal * (i + 1) / (n_slow + 1)) for i in range(n_slow)]
        for i in range(n_normal):
            if i in positions:
                slots.append({"kind": "slow"})
            slots.append({"kind": "normal"})
        slots.append({"kind": "finale"})
    else:
        slots = [{"kind": "normal"}] * (total_beats // shot_beats)

    chosen: list[Window] = []

    def ok(w: Window, prev: Window | None, nxt_section: str | None = None, nxt_win=None) -> bool:
        if any(_clash(w, c) for c in chosen):
            return False
        if prev is not None and (w.section == prev.section or _near(prev, w)):
            return False
        if nxt_section and w.section == nxt_section:
            return False
        if nxt_win is not None and _near(w, nxt_win):
            return False
        return True

    # pre-pick slow-mo shots: the closest, smoothest passes, from different sections
    slow_needed = sum(1 for s in slots if s["kind"] != "normal")
    ranked_slow = sorted(pool, key=lambda w: -(0.65 * w.closeness + 0.35 * w.smoothness))
    slow_picks: list[Window] = []
    for w in ranked_slow:
        if len(slow_picks) == slow_needed:
            break
        if all(not _clash(w, s) and w.section != s.section for s in slow_picks):
            slow_picks.append(w)
    for w in ranked_slow:  # relax the different-section rule if we ran short
        if len(slow_picks) == slow_needed:
            break
        if w not in slow_picks and all(not _clash(w, s) for s in slow_picks):
            slow_picks.append(w)
    # best one is the finale
    slow_iter = iter(slow_picks[1:] + slow_picks[:1]) if slow_picks else iter([])
    for s in slots:
        if s["kind"] != "normal":
            s["win"] = next(slow_iter, None)
    chosen.extend(s["win"] for s in slots if s.get("win"))

    ranked = sorted(pool, key=lambda w: -w.score())
    prev = None
    for i, s in enumerate(slots):
        if s.get("win"):
            prev = s["win"]
            continue
        if s["kind"] != "normal":  # couldn't find a slow-mo shot: fall back to a normal shot
            s["kind"] = "normal"
        nxt = slots[i + 1].get("win") if i + 1 < len(slots) else None
        pick = next((w for w in ranked if ok(w, prev, nxt.section if nxt else None, nxt)), None)
        if pick is None:  # relax only the section rule; never put the same moment back to back
            pick = next((w for w in ranked if not any(_clash(w, c) for c in chosen)
                         and not _near(prev, w) and not _near(w, nxt)), None)
        if pick is None:
            s["skip"] = True
            continue
        s["win"] = pick
        chosen.append(pick)
        prev = pick
    slots = [s for s in slots if s.get("win")]  # drop unfilled slots so neighbours are real neighbours
    _spread(slots)

    segments = []
    for s in slots:
        w = s.get("win")
        if not w:
            continue
        if s["kind"] == "normal":
            seg = {"clip": w.clip, "start": w.start, "end": round(w.start + shot_beats * beat, 4), "speed": 1.0}
        else:
            beats = 2 * shot_beats  # one short slow-mo (~2.7s)
            src = beats * beat * 0.5
            # needs more source than one window: centre it, else extend backwards/forwards,
            # but never into a bad moment or footage used by another shot
            used = [c for c in chosen if c is not w]
            seg = None
            for start in ((w.start + w.end) / 2 - src / 2, w.end - src, w.start):
                start = max(0.0, start)
                cand = (start, start + src)
                ext = [x for x in windows if x.clip == w.clip and x.start < cand[1] and x.end > cand[0]]
                covered = sum(min(x.end, cand[1]) - max(x.start, cand[0]) for x in ext)
                if (all(x.usable for x in ext) and covered >= src - 0.05
                        and not any(c.clip == w.clip and c.start < cand[1] and cand[0] < c.end for c in used)):
                    seg = {"clip": w.clip, "start": round(cand[0], 4), "end": round(cand[1], 4), "speed": 0.5}
                    break
            if seg is None:  # stay inside the window: shorter slow-mo
                seg = {"clip": w.clip, "start": w.start, "end": w.end, "speed": 0.5}
        seg.update({"effect": "none", "window": w.id, "section": w.section})
        if w.trim_top:
            seg["trim_top"] = w.trim_top
        segments.append(seg)

    # short on clean footage? stretch the closest normal-speed passes into extra slow-mo
    used_beats = sum(round((g["end"] - g["start"]) / g["speed"] / beat) for g in segments)
    if slowmo:
        by_win = {w.id: w for w in windows}
        cands = sorted((g for g in segments[1:-1] if g["speed"] == 1.0),
                       key=lambda g: -by_win[g["window"]].closeness)
        max_slow = 1  # never stretch with extra slow-mo: the owner finds more than one too much
        for g in cands:
            if used_beats + shot_beats > total_beats or sum(x["speed"] < 1 for x in segments) >= max_slow:
                break
            g["speed"] = 0.5
            used_beats += shot_beats

    return {
        "reasoning": "House style: vetted clean shots, alternating track sections, slow-mo on the closest passes, "
                     "best shot last.",
        "title": "", "outro_text": "", "aspect": aspect, "grade": grade, "beat_sync": False,
        "music_volume": 0.0, "original_audio_volume": 0.0 if mute else 1.0, "mute": mute,
        "bpm": bpm, "segments": segments, "planner": "house",
    }


def check_plan(plan: dict, windows: list[Window]) -> list[str]:
    """Return a list of rule violations (empty = good)."""
    problems = []
    segs = plan["segments"]
    by_id = {w.id: w for w in windows}
    for i, (a, b) in enumerate(zip(segs, segs[1:])):
        if a.get("section") and a.get("section") == b.get("section"):
            problems.append(f"shots {i + 1} and {i + 2} are both from {a['section']}")
        if a["clip"] == b["clip"] and a["start"] < b["end"] + NEIGHBOUR_GAP and b["start"] < a["end"] + NEIGHBOUR_GAP:
            problems.append(f"shots {i + 1} and {i + 2} are the same continuous moment")
    for i, a in enumerate(segs):
        w = by_id.get(a.get("window"))
        if w and not w.usable:
            problems.append(f"shot {i + 1} uses an unusable window ({', '.join(w.issues)})")
        for j in range(i + 1, len(segs)):
            b = segs[j]
            if a["clip"] == b["clip"] and a["start"] < b["end"] - 0.02 and b["start"] < a["end"] - 0.02:
                problems.append(f"shots {i + 1} and {j + 1} reuse the same footage")
    return problems
