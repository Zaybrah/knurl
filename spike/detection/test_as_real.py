"""Tests for darts that are more like real ones, in a recipe that is there already. Run: python test_as_real.py"""
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.join(HERE, "made_up"), os.path.join(HERE, "real_boards")]
from as_real import as_real, shows
from board import apply_h, calibration_points_mm, homography
from paste import paste
from scenes import SIDE, light

DARTS = [{"x": 20.0, "y": 60.0, "point": 26.0, "depth": 5.0, "barrel": 48.0}, {"x": -70.0, "y": -30.0, "point": 26.0, "depth": 7.0, "barrel": 48.0}]


def refused(f):
    try:
        f()
    except SystemExit:
        return True


def test_only_the_depth_changes():
    """And one dart has one depth in all its pictures."""
    scenes = [{"name": f"s{i}-{e}", "seed": i, "tilt": 30.0, "xy": [[0.1, 0.2]], "darts": DARTS[:n]} for i in range(400) for e, n in (("a", 1), ("b", 2))]
    new = as_real(scenes)
    for s, n in zip(scenes, new):
        assert {k: v for k, v in n.items() if k not in ("darts", "depth_of")} == {k: v for k, v in s.items() if k != "darts"}
        assert all({k: v for k, v in b.items() if k != "depth"} == {k: v for k, v in a.items() if k != "depth"} for a, b in zip(s["darts"], n["darts"]))
    assert all(a["darts"][0]["depth"] == b["darts"][0]["depth"] for a, b in zip(new[::2], new[1::2]))
    assert as_real(scenes) == new and refused(lambda: as_real(new))


def test_how_much_of_the_point_shows():
    mm = np.array([[shows(i, j, p) for j in range(3)] for i, p in enumerate(np.random.default_rng(1).uniform(19, 34, 4000))])
    assert 14 < np.median(mm) < 16 and 5 <= mm.min() < 6 and 25 < mm.max() <= 28
    assert np.median(np.ptp(mm, axis=1)) < 3 and np.percentile(np.ptp(mm, axis=1), 95) < 5, "the darts of a turn are nearly the same"
    assert shows(1, 0, 19.0) <= 16, "at least 3 mm is inside"


def test_the_spot_is_only_narrow_when_the_recipe_says_so():
    mm = calibration_points_mm()
    cal = mm * 1.8 + SIDE / 2
    back = np.random.default_rng(1).normal(150, 3, (SIDE, SIDE, 3)).clip(0, 255).astype(np.uint8)
    old = {"name": "a", "photo": "p", "seed": 4, "xy": np.vstack([cal, apply_h(homography(mm, cal), [[d["x"], -d["y"]] for d in DARTS])]) / SIDE, "darts": DARTS, "aged": 1, "wall": False, "scale": 1.0}
    old["field"] = light(back, cal)
    (new,) = as_real([old])
    assert new["spot"] == "narrow" and "spot" not in as_real([{k: v for k, v in old.items() if k != "photo"}])[0]
    empty = np.zeros((SIDE, SIDE, 4), np.float16), np.ones((SIDE, SIDE), np.float32), np.ones((SIDE, SIDE), np.float32)
    a, b, none = (paste(s, back, *empty).astype(float).mean(2) for s in (old, new, dict(old, darts=[])))
    yy, xx = np.mgrid[0:SIDE, 0:SIDE]
    away = np.hypot(xx - old["xy"][4][0] * SIDE, yy - old["xy"][4][1] * SIDE) / 1.8

    def left(im, low, high):
        ring = (away >= low) & (away < high)
        return (im[ring].mean() / none[ring].mean()) ** (2.2 / 0.6)  # paste.py fits a shadow to the contrast of the photo, and an even grey one has the least

    # The light that is left on the board around a point: with the wide spot as it was, and with the narrow one the same as further on from 4 mm.
    assert abs(left(a, 3.9, 4.1) - (1 - 0.22 * np.exp(-((4 / 4.5) ** 2)))) < 0.02 and left(b, 3.9, 4.1) > 0.99
    assert left(a, 0, 0.6) < 0.45 and 0.5 < left(b, 0, 0.6) < 0.65


if __name__ == "__main__":
    tests = [v for k, v in list(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
        print("ok", t.__name__)
    print(len(tests), "tests pass")
