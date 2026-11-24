import numpy as np

from driftcut.beatmaker import SR, make_beat
from driftcut.music import onset_envelope, snap_cuts


def test_snap_cuts_land_on_beats():
    beats = list(np.arange(0, 40, 0.5))
    out = snap_cuts([1.3, 0.9, 2.2, 1.1], beats)
    t = np.cumsum(out)
    assert all(min(abs(b - x) for b in beats) < 1e-9 for x in t)


def test_beatmaker_length():
    y = make_beat(bpm=88, bars=2, tape_stop=False)
    assert abs(len(y) / SR - (2 * 4 * 60 / 88 + 0.5)) < 0.05
    assert np.max(np.abs(y)) <= 1.0
    assert onset_envelope(y).max() > 0
