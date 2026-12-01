import datetime as dt
import random

from driftcut.vision import Window
from driftcut.youtube import WIN_LEN, _takes, chapters_by_time, filmed_at, plan_youtube


def make_event(n=40, seed=0):
    rng = random.Random(seed)
    t0 = dt.datetime(2026, 3, 14, 9, 0, tzinfo=dt.timezone(dt.timedelta(hours=1)))
    clips, windows, t = {}, [], t0
    ids = [f"v{i + 1:03d}" for i in range(n)]
    for i, cid in enumerate(ids):
        t += dt.timedelta(minutes=rng.choice([2, 3, 5, 90]) if i else 0)  # occasional big gap = new session
        dur = rng.uniform(10, 40)
        clips[cid] = {"name": f"IMG_{i}.MOV", "path": f"/x/{cid}.mp4", "filmed": t.isoformat(), "duration": dur}
        k = 0
        while (k + 1) * WIN_LEN <= dur:
            w = Window(f"{cid}w{k:03d}", cid, k * WIN_LEN, (k + 1) * WIN_LEN, action=rng.random(),
                       closeness=rng.uniform(1, 10), smoothness=rng.uniform(1, 10), section="drift")
            w.usable = rng.random() > 0.25
            windows.append(w)
            k += 1
    # shuffle the dict order: the planner must not rely on input order
    items = list(clips.items())
    rng.shuffle(items)
    return dict(items), windows


def test_chapters_split_on_gaps_and_are_chronological():
    clips, _ = make_event()
    chs = chapters_by_time(clips)
    assert len(chs) >= 2
    flat = [c for ch in chs for c in ch]
    assert flat == sorted(clips, key=lambda c: clips[c]["filmed"])


def test_plan_is_chronological_within_chapters_and_hits_length():
    clips, windows = make_event()
    plan = plan_youtube(clips, windows, minutes=6, title="Test")
    assert abs(plan["total"] - 360) < 60
    for name in plan["chapters"]:
        segs = [s for s in plan["segments"] if s.get("part") == name and "clip" in s]
        keys = [(clips[s["clip"]]["filmed"], s["start"]) for s in segs]
        assert keys == sorted(keys)
    by_id = {w.id: w for w in windows}
    for s in plan["segments"]:
        if "clip" in s and s["part"] not in ("teaser", "Highlights"):
            for w in windows:
                if w.clip == s["clip"] and w.start >= s["start"] - 1e-6 and w.end <= s["end"] + 1e-6:
                    assert w.usable, "plan used a rejected window"
    assert plan["segments"][-1]["card"] == "Thanks for watching"


def test_takes_respect_lengths():
    clips, windows = make_event(10, seed=2)
    for t in _takes(windows):
        assert t["end"] - t["start"] <= 7.0 + 1e-6


def test_filmed_at_reads_iphone_creationdate(tmp_path):
    import subprocess
    p = tmp_path / "a.mov"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=64x64:d=1", "-metadata",
                    "com.apple.quicktime.creationdate=2026-03-14T10:22:33+0100", "-movflags", "use_metadata_tags",
                    str(p)], check=True)
    assert filmed_at(p).startswith("2026-03-14T10:22:33+01:00")
