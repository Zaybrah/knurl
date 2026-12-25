"""Tests for the extra weight of false tips on made-up darts. Run: python test_on_darts.py"""
import math
import os
import sys
import tempfile

import cv2
import numpy as np
import pandas as pd
import torch

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "made_up"))
from board import apply_h, calibration_points_mm, homography
from dataset import KEEP_MM, SPOT, DartsDataset, mark_places
from model import focal_loss
from on_darts import WING, camera, corners, places, places_in

DART = {"x": 20.0, "y": 60.0, "yaw": 8.0, "pitch": 12.0, "roll": 30.0, "depth": 5.0, "point": 26.0, "barrel": 48.0, "shaft": 35.0,
        "shaft_r": 2.5, "flight_len": 40.0, "flight_w": 20.0, "shape": "standard"}
SCENE = {"tilt": 20.0, "side": 190.0, "dist": 900.0, "roll": 2.0, "zoom": 1.0, "off": [0.01, -0.02], "darts": [DART]}
HS, STRIDE = 160, 4


def old_loss(logits, gt):
    """As it was before there were weights."""
    p = torch.sigmoid(logits).clamp(1e-4, 1 - 1e-4)
    pos = gt.eq(1).float()
    return -((torch.log(p) * (1 - p) ** 2 * pos).sum() + (torch.log(1 - p) * p**2 * (1 - gt) ** 4 * (1 - pos)).sum()) / pos.sum().clamp(min=1)


def heat_with_tip(x=80, y=80):
    gt = torch.zeros(1, 5, HS, HS)
    ys, xs = torch.meshgrid(torch.arange(HS), torch.arange(HS), indexing="ij")
    gt[0, 4] = torch.exp(-((xs - x) ** 2 + (ys - y) ** 2) / (2 * 1.5**2))
    return gt


def test_without_weights_the_loss_is_the_same():
    logits, gt = torch.randn(2, 5, HS, HS, generator=torch.Generator().manual_seed(1)), heat_with_tip().repeat(2, 1, 1, 1)
    assert torch.equal(focal_loss(logits, gt), old_loss(logits, gt))
    assert torch.equal(focal_loss(logits, gt, torch.zeros(2, HS, HS), 4.0), old_loss(logits, gt))


def test_a_false_tip_on_a_dart_counts_four_times():
    gt = heat_with_tip()
    quiet = torch.full((1, 5, HS, HS), -9.0)

    def costs(x, y, channel=4, marked=True):
        """What one false peak adds, at a place that is marked or not."""
        on = torch.zeros(1, HS, HS)
        if marked:
            on[0, y, x] = 1
        peak = quiet.clone()
        peak[0, channel, y, x] = 0.0
        return float(focal_loss(peak, gt, on, 4.0) - focal_loss(quiet, gt, on, 4.0))

    full = -math.log(0.5) * 0.25
    assert abs(costs(20, 20, marked=False) - full) < 1e-3
    assert abs(costs(20, 20) - 4 * full) < 1e-3
    # Two cells from a real tip a mistake was mild. Marked, it counts as much as anywhere else.
    assert costs(82, 80, marked=False) < 0.15 * full
    assert abs(costs(82, 80) - 4 * full) < 1e-3
    # The board's own four points have nothing to do with it.
    assert abs(costs(20, 20, channel=2) - full) < 1e-3


def test_a_right_tip_costs_the_same():
    gt = heat_with_tip()
    on = torch.ones(1, HS, HS)
    good = torch.full((1, 5, HS, HS), -9.0)
    good[0, 4, 80, 80] = 2.0
    worse = good.clone()
    worse[0, 4, 80, 80] = -2.0
    assert abs(float(focal_loss(worse, gt, on, 4.0) - focal_loss(good, gt, on, 4.0)) - float(old_loss(worse, gt) - old_loss(good, gt))) < 1e-4


def test_marks_places_but_not_close_to_a_real_tip():
    cal = apply_h(np.array([[1.4, 0, 320], [0, 1.4, 320], [0, 0, 1.0]]), calibration_points_mm())  # straight in front, 1.4 pixels a mm
    tip = np.array([[300.0, 300.0]])
    on = mark_places(np.array([[400.0, 200.0]]), tip, cal, HS, STRIDE)
    assert on[50, 100] == 1 and on[49, 99] == 1
    assert 9 <= on.sum() <= math.pi * (SPOT + 1) ** 2
    assert mark_places(tip, tip, cal, HS, STRIDE).sum() < 12
    beside = mark_places(tip + [8 * 1.4, 0], tip, cal, HS, STRIDE)
    ys, xs = np.nonzero(beside)
    away = np.hypot((xs + 0.5) * STRIDE - 300, (ys + 0.5) * STRIDE - 300) / 1.4
    assert len(away) > 5 and away.min() >= KEEP_MM
    assert mark_places(np.zeros((0, 2)), tip, cal, HS, STRIDE).sum() == 0
    assert mark_places(np.array([[-50.0, 900.0]]), tip, cal, HS, STRIDE).sum() == 0


def test_places_are_on_the_dart():
    p = places(dict(DART, yaw=0.0, pitch=0.0, roll=0.0))
    assert np.allclose(p[0], [20, 60, 21])  # the point is 26 mm, 5 of them in the board
    n = len(corners(DART))
    assert len(p) == 1 + 4 * n
    # Beside the shaft by the width of the flight at most, and behind the barrel.
    out = np.hypot(p[1:, 0] - 20, p[1:, 1] - 60)
    assert out.max() <= 20 + 2.5 and out.min() > 8 and p[1:, 2].min() > 21 + 48
    for shape in WING:
        assert 1 <= len(corners(dict(DART, shape=shape))) <= 5, shape


def test_a_leaning_dart_leans_the_right_way():
    p = places(DART)
    axis = np.array([math.sin(math.radians(8)), math.sin(math.radians(12)), math.cos(math.radians(8)) * math.cos(math.radians(12))])
    assert np.allclose(p[0], np.array([20, 60, 0]) + 21 * axis / np.linalg.norm(axis))
    # The four wings lie around that same line.
    middle = p[1:].reshape(4, -1, 3).mean(0) - [20, 60, 0]
    assert np.allclose(np.cross(middle, axis), 0, atol=1e-6)


def test_the_labels_of_a_scene():
    on, labels = places_in(SCENE)
    assert labels.shape == (5, 2) and on.shape == (1 + 4 * len(corners(DART)), 2)
    # The point that is farthest away is at 37.7% of the side.
    assert abs(np.hypot(*(labels[:4] - 0.5 + [0.01, 0.02]).T).max() - 0.377) < 1e-9
    empty, only = places_in(dict(SCENE, darts=[]))
    assert empty.shape == (0, 2) and only.shape == (4, 2)
    cal, see = camera(SCENE)
    assert np.allclose(see(cal), labels[:4])


def picture_set(folder):
    os.makedirs(f"{folder}/made")
    cv2.imwrite(f"{folder}/made/a.jpg", np.random.default_rng(0).integers(0, 255, (800, 800, 3), np.uint8))
    _, labels = places_in(SCENE)
    return pd.DataFrame([{"img_folder": "made", "img_name": "a.jpg", "xy": labels.tolist()}]), labels


def test_the_places_move_with_the_picture_and_change_nothing_else():
    with tempfile.TemporaryDirectory() as folder:
        df, labels = picture_set(folder)
        plain, weighed = (DartsDataset(df, folder, 640, train=True, seed=3) for _ in range(2))
        # At one of the board's own points, so the map has to be where that point goes, however the picture is turned.
        weighed.places = {"made/a.jpg": labels[:1]}
        for k in range(12):
            torch.manual_seed(k)
            a, ta = plain[0]
            torch.manual_seed(k)
            b, tb = weighed[0]
            assert torch.equal(a, b) and "on_darts" not in ta
            assert all(torch.equal(ta[key], tb[key]) for key in ta)
            x, y = tb["xy"][0].tolist()
            ys, xs = np.nonzero(tb["on_darts"].numpy())
            if not (10 < x < 630 and 10 < y < 630):
                continue
            assert len(xs) >= 9 and abs((xs.mean() + 0.5) * STRIDE - x) < STRIDE and abs((ys.mean() + 0.5) * STRIDE - y) < STRIDE


def test_counts_as_the_page_does():
    from steady import as_page
    cal = apply_h(np.array([[1.4, 0, 320], [0, 1.4, 320], [0, 0, 1.0]]), calibration_points_mm())
    at = np.array([[0.0, 0], [6, 0], [0, 8], [40, 0], [0, 60], [-60, 0]])  # mm from the first one
    r = {"cal": cal, "cal_conf": np.full(4, 0.9), "darts": 320 + 1.4 * at, "conf": np.array([0.9, 0.6, 0.7, 0.5, 0.45, 0.4])}
    kept = as_page(r)
    # 6 mm away and weak: left out. 8 mm away and strong: another dart. Then the strongest three.
    assert kept["conf"].tolist() == [0.9, 0.7, 0.5] and np.allclose(kept["darts"], r["darts"][[0, 2, 3]])
    lost = dict(r, cal_conf=np.array([0.9, 0.9, 0.1, 0.9]))
    assert as_page(lost) is lost

def test_photos_without_known_places_have_none():
    with tempfile.TemporaryDirectory() as folder:
        df, _ = picture_set(folder)
        ds = DartsDataset(df, folder, 640, train=True)
        ds.places = {}
        assert ds[0][1]["on_darts"].sum() == 0


if __name__ == "__main__":
    for name, test in list(globals().items()):
        if name.startswith("test_"):
            test()
            print("ok", name)
