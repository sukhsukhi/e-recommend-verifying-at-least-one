"""Rules the house planner must never break."""
import random

import pytest

from driftcut.house import NEIGHBOUR_GAP, check_plan, plan_house
from driftcut.vision import Window

BEAT = 60 / 88
W = 2 * BEAT
SECTIONS = ["ESSES", "ISLAND", "KERBS", "SHELF", "LENS"]


def make_windows(n_clips=3, per_clip=20, bad_rate=0.3, seed=0):
    rng = random.Random(seed)
    out = []
    for c in range(n_clips):
        for k in range(per_clip):
            w = Window(f"c{c:02d}w{k:03d}", f"c{c:02d}", round(k * W, 4), round((k + 1) * W, 4),
                       action=rng.random(), closeness=rng.uniform(2, 10), smoothness=rng.uniform(2, 10),
                       section=rng.choice(SECTIONS))
            if rng.random() < bad_rate:
                w.usable, w.issues = False, [rng.choice(["crash", "people", "contact"])]
            out.append(w)
    return out


@pytest.mark.parametrize("seed", range(25))
def test_rules_hold(seed):
    windows = make_windows(seed=seed)
    plan = plan_house(windows, duration=28, bpm=88)
    assert check_plan(plan, windows) == []
    by_id = {w.id: w for w in windows}
    segs = plan["segments"]
    assert all(by_id[s["window"]].usable for s in segs)
    for a, b in zip(segs, segs[1:]):
        assert a["section"] != b["section"]
        assert not (a["clip"] == b["clip"] and a["start"] < b["end"] + NEIGHBOUR_GAP and b["start"] < a["end"] + NEIGHBOUR_GAP)
    assert segs[-1]["speed"] == 0.5  # slow-mo finale


@pytest.mark.parametrize("seed", range(10))
def test_length_and_beats(seed):
    windows = make_windows(seed=seed, bad_rate=0.1)
    plan = plan_house(windows, duration=28, bpm=88)
    total = sum((s["end"] - s["start"]) / s["speed"] for s in plan["segments"])
    assert 0.8 * 28 <= total <= 28 + BEAT
    for s in plan["segments"]:  # every shot is a whole number of beats
        beats = (s["end"] - s["start"]) / s["speed"] / BEAT
        assert abs(beats - round(beats)) < 0.01


def test_slowmo_is_capped():
    windows = make_windows(n_clips=1, per_clip=14, bad_rate=0.4, seed=3)
    plan = plan_house(windows, duration=28, bpm=88)
    segs = plan["segments"]
    assert sum(s["speed"] < 1 for s in segs) <= max(3, round(0.4 * len(segs)))


def test_too_little_footage_raises():
    windows = make_windows(n_clips=1, per_clip=4, bad_rate=1.0)
    with pytest.raises(RuntimeError):
        plan_house(windows, duration=28, bpm=88)


def test_trim_top_carried_into_plan():
    windows = make_windows(seed=1, bad_rate=0)
    for w in windows:
        w.trim_top = 0.2
    plan = plan_house(windows, duration=20, bpm=88)
    assert all(s.get("trim_top") == 0.2 for s in plan["segments"])
