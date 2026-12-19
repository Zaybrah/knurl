"""Scoring checks against hand-computed board positions (no model needed)."""
import math

import numpy as np

from board import calibration_points_mm, homography, apply_h, score_mm, score_image_points


def polar(r, deg):
    return r * math.cos(math.radians(deg)), -r * math.sin(math.radians(deg))


def test_segments():
    assert score_mm(0, 0) == ("DB", 50)
    assert score_mm(10, 0) == ("SB", 25)
    assert score_mm(*polar(103, 90)) == ("T20", 60)
    assert score_mm(*polar(165, 90)) == ("D20", 40)
    assert score_mm(*polar(130, 90)) == ("S20", 20)
    assert score_mm(*polar(50, 0)) == ("S6", 6)
    assert score_mm(*polar(103, 180)) == ("T11", 33)
    assert score_mm(*polar(165, 270)) == ("D3", 6)
    assert score_mm(*polar(103, 72)) == ("T1", 3)
    assert score_mm(*polar(103, 108)) == ("T5", 15)
    assert score_mm(*polar(175, 90)) == ("MISS", 0)
    # either side of the 20/1 wire at 81 degrees
    assert score_mm(*polar(103, 81.5))[0] == "T20"
    assert score_mm(*polar(103, 80.5))[0] == "T1"


def test_homography_roundtrip():
    cal = calibration_points_mm()
    img = np.array([[400, 110], [430, 690], [120, 420], [700, 380]], float)
    h = homography(cal, img)
    dart_img = apply_h(h, [polar(103, 90)])
    scored = score_image_points(img, dart_img)
    assert scored[0][0] == "T20"


if __name__ == "__main__":
    test_segments()
    test_homography_roundtrip()
    print("ok")
