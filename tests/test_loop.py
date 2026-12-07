import subprocess

import pytest

from driftcut.loop import find_loop_points, make_loop
from driftcut.media import probe


@pytest.fixture(scope="module")
def periodic_video(tmp_path_factory):
    """A 'car' (white box) lapping every 2s, with a non-periodic first/last bit so the loop must be found."""
    p = tmp_path_factory.mktemp("v") / "lap.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=gray:s=180x320:r=30:d=7.3",
                    "-f", "lavfi", "-i", "color=c=white:s=30x20:r=30:d=7.3", "-filter_complex",
                    "[0][1]overlay=x='60+60*sin(2*PI*t/2)':y='150+60*cos(2*PI*t/2)'",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(p)], check=True)
    return str(p)


def test_finds_a_whole_number_of_laps(periodic_video):
    pts = find_loop_points(periodic_video, search=2.0)
    laps = (pts["end"] - pts["start"]) / 2.0
    assert abs(laps - round(laps)) < 0.08
    assert pts["seam_diff"] < pts["naive_seam_diff"]


def test_loop_is_whole_bars(periodic_video, tmp_path):
    out = tmp_path / "loop.mp4"
    rep = make_loop(periodic_video, str(out), search=2.0, xfade=0.3, bpm=120, log=lambda m: None)
    assert abs(rep["bars"] - round(rep["bars"])) < 0.03
    assert abs(rep["speed_change"] - 1) <= 0.061
    assert probe(out, "x").duration > 3


def test_track_filter_keeps_shape_for_3x4_source():
    from driftcut.render import track_filter
    seg = {"start": 0.0, "speed": 1.0, "track": [[0, 0.5, 0.5, 1.0], [1, 0.6, 0.5, 1.5]]}
    f = track_filter(seg, 1080, 1920, 30, 1216, 1616)
    assert f.startswith("pad=1216:2162:")  # padded to 9:16 before zooming
    assert "1.33787*(" in f                 # zoom 1 = tallest 9:16 window inside the real picture
