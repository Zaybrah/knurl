"""Tests for turned boards, the mix of a round, choosing the round, and darts in photos of real boards. Run: python test_real_boards.py"""
import json
import math
import os
import sys
import tempfile

import cv2
import numpy as np
import pandas as pd
import torch

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.join(HERE, "made_up"), os.path.join(HERE, "real_boards")]
from board import apply_h, calibration_points_mm, homography
from choose_steady import BASE, choose, rounds, shortlist
from dataset import DartsDataset, random_homography, random_turn, upright
from divide import divide
from train import MixSampler
from turned import measure, off_mm, turn_of

MM = calibration_points_mm()
CAL = MM * 1.5 + 320


def test_no_set_may_lose_boards_when_every_set_counts():
    """Two sets: round 1 has more darts, but loses 5% of the boards of the second set. Together that is under 1%."""
    each = {0: [(400, 40, 30, 2000, 0, 2000), (90, 5, 5, 200, 0, 200)], 1: [(440, 40, 30, 2000, 0, 2000), (95, 5, 5, 190, 0, 200)]}
    found = {e: tuple(map(sum, zip(*v))) for e, v in each.items()}
    assert choose(found) == 1 and choose(found, each) == 0
    assert choose(found, each, [.01, .06]) == 1, "a set of hard boards can have its own limit"
    assert choose({1: found[1]}, {1: each[1]}) is None and choose({1: found[1]}) == 1, "no name when every round is out"


def test_without_turned_the_random_views_are_the_same():
    """The first number drawn is the angle, as it was."""
    for seed in range(20):
        a, b = np.random.default_rng(seed), np.random.default_rng(seed)
        ang = math.radians(b.uniform(-10, 10))
        m = random_homography(640, a)
        s = math.exp(b.uniform(math.log(0.75), math.log(1.15)))
        b.uniform(-0.07, 0.07, 2)
        if b.uniform() < 0.7:
            b.uniform(-0.1, 0.1, (4, 2))
        if b.uniform() < 0.4:
            b.uniform(0.6, 1.0), b.integers(4)
        assert a.uniform() == b.uniform(), "it draws as many random numbers as before"
        if np.allclose(m[2], [0, 0, 1]):
            assert abs(math.hypot(m[0, 0], m[1, 0]) - s) < 1e-9 and abs(math.atan2(m[1, 0], m[0, 0]) - ang) < 1e-9


def test_how_far_boards_are_turned():
    rng = np.random.default_rng(1)
    a = np.abs([random_turn(rng) for _ in range(40000)])
    # 60%, a fifth of the 30%, and 1/18 of the 10% stay within 10 degrees.
    assert abs((a <= 10).mean() - (0.6 + 0.3 * 10 / 45 + 0.1 * 10 / 180)) < 0.01
    assert abs((a > 45).mean() - 0.1 * 135 / 180) < 0.005 and a.max() > 170


def test_labels_turn_with_the_picture():
    """A dot on the 5/20 wire has to be where the label says, also when the board is far round."""
    with tempfile.TemporaryDirectory() as d:
        os.makedirs(d + "/a")
        im = np.zeros((800, 800, 3), np.uint8)
        cal = (MM * 1.6 + 400) / 800
        for i, (x, y) in enumerate(cal * 800):
            cv2.circle(im, (round(x), round(y)), 9, (255, 255, 255) if i == 0 else (90, 90, 90), -1)
        cv2.imwrite(d + "/a/x.png", im)
        ds = DartsDataset(pd.DataFrame([{"img_folder": "a", "img_name": "x.png", "xy": cal.tolist()}]), d, 640, train=True, turned=True)
        torch.manual_seed(3)
        far = 0
        for _ in range(60):
            img, tgt = ds[0]
            p = tgt["xy"][:4].numpy()
            up = p[0] - p[1]
            far += abs(math.degrees(math.atan2(up[0], -up[1]))) > 25
            x, y = p[0]
            if 12 < x < 628 and 12 < y < 628:
                g = img.numpy().mean(0)
                spot = g[int(y) - 2:int(y) + 3, int(x) - 2:int(x) + 3].mean()
                others = [g[int(b) - 2:int(b) + 3, int(a) - 2:int(a) + 3].mean() for a, b in p[1:] if 12 < a < 628 and 12 < b < 628]
                assert all(spot > o for o in others)
        assert far > 5


def test_the_mix_of_a_round():
    g = lambda: torch.Generator().manual_seed(5)
    old = list(MixSampler(1000, 5000, 0.45, 600, g()))
    n_real, n_made, k = 1000, 5000, 270
    gen = g()
    real, made = torch.randperm(n_real, generator=gen)[:600 - k], torch.randperm(n_made, generator=gen)[:k] + n_real
    both = torch.cat([real, made])
    assert old == both[torch.randperm(600, generator=gen)].tolist(), "without real boards nothing changes"
    new = np.array(list(MixSampler(1000, 5000, 0.30, 600, g(), (700, 0.15))))
    assert len(new) == len(set(new.tolist())) == 600
    assert [(new < 1000).sum(), ((new >= 1000) & (new < 6000)).sum(), (new >= 6000).sum()] == [330, 180, 90] and new.max() < 6700


def test_wrong_wires():
    assert off_mm(CAL, CAL) < 1e-6
    one_wire = apply_h(homography(MM, CAL), [[170 * math.sin(math.radians(a + 18)), -170 * math.cos(math.radians(a + 18))] for a in (-9, 171, 261, 81)])
    assert 30 < off_mm(one_wire, CAL) < 60
    m = turn_of(CAL, 90)  # clockwise: what was at the top comes to the right
    top = np.array([320, 100]) @ m[:, :2].T + m[:, 2]
    assert top[0] > 500 and abs(top[1] - 320) < 1
    with tempfile.TemporaryDirectory() as d:
        os.makedirs(d + "/a")
        cv2.imwrite(d + "/a/x.png", np.zeros((640, 640, 3), np.uint8))
        df = pd.DataFrame([{"img_folder": "a", "img_name": "x.png", "xy": (CAL / 640).tolist()}])
        # A model that always says "upright", as 0.3.0 nearly does, and one that finds nothing.
        assert measure(df, d, lambda im: CAL, [0, 30]) == {0: [1, 1, 0], 30: [1, 1, 1]}
        assert measure(df, d, lambda im: None, [0, 30]) == {0: [1, 0, 0], 30: [1, 0, 0]}


def test_choosing_the_round():
    line = "EPOCH {} loss 0/0 time 1s d1: dart {} visit 0 pcs 0 cal 1px extra 9 d2: dart {} visit 0 pcs 0 cal 1px extra 1 made: dart {} visit 0 pcs 0 cal 1px extra {}"
    rows = rounds([line.format(0, 0.95, 0.95, 0.80, 40), line.format(1, 0.95, 0.95, 0.82, 40), line.format(2, 0.80, 0.80, 0.99, 0), line.format(3, 0.95, 0.95, 0.70, 0)], 100)
    assert round(rows[1][1]) == 42 and rows[2][0] < BASE - 0.01
    assert shortlist(rows, 8) == [3, 1, 0] and shortlist(rows, 2) == [3, 1], "round 2 is too bad on the photos"
    assert choose({1: (380, 40, 60, 1000, 0, 1000), 2: (390, 40, 90, 1000, 0, 1000)}) == 1, "steadier wins"
    assert choose({1: (380, 40, 60, 1000, 11, 1000), 2: (300, 40, 90, 1000, 10, 1000)}) == 2, "more than 1% on the wrong wires doesn't take part"
    assert choose({1: (380, 40, 60, 1000, 90, 1000), 2: (300, 40, 90, 1000, 40, 1000)}) == 2, "when all have more, the fewest"
    assert choose({1: (380, 40, 60, 900, 0, 1000), 2: (300, 40, 90, 995, 0, 1000)}) == 2, "a board that isn't found counts as well"


def test_boards_are_put_upright():
    for deg in (0, 7, -35, 100, 180, -170):
        m = turn_of(CAL, deg)
        there = CAL @ m[:, :2].T + m[:, 2]
        back = apply_h(upright(there), there)
        assert np.abs(back - CAL).max() < 1e-6, deg
    with tempfile.TemporaryDirectory() as d:
        os.makedirs(d + "/a")
        m = turn_of(CAL, 100)
        cal = CAL @ m[:, :2].T + m[:, 2]
        im = np.zeros((640, 640, 3), np.uint8)
        cv2.circle(im, tuple(np.round(cal[0]).astype(int).tolist()), 9, (255, 255, 255), -1)
        cv2.imwrite(d + "/a/x.png", im)
        ds = DartsDataset(pd.DataFrame([{"img_folder": "a", "img_name": "x.png", "xy": (cal / 640).tolist()}]), d, 640, train=True)
        for ds.upright in (False, True):
            torch.manual_seed(3)
            for _ in range(20):
                img, tgt = ds[0]
                p = tgt["xy"][:4].numpy()
                up = p[0] - p[1]
                turn = abs(math.degrees(math.atan2(up[0], -up[1])))
                assert (turn < 45) if ds.upright else (turn > 55), turn
                x, y = p[0]
                if 12 < x < 628 and 12 < y < 628:
                    g = img.numpy().mean(0)
                    assert g[int(y) - 2:int(y) + 3, int(x) - 2:int(x) + 3].mean() > np.median(g), "the label turns with the picture"


def test_how_far_and_which_sets_turn():
    rng = np.random.default_rng(2)
    a = np.abs([random_turn(rng, 45) for _ in range(20000)])
    assert a.max() <= 45 and abs((a > 10).mean() - 0.4 * 35 / 45) < 0.01
    with tempfile.TemporaryDirectory() as d:
        os.makedirs(d + "/a"), os.makedirs(d + "/b")
        cv2.imwrite(d + "/a/x.png", np.zeros((640, 640, 3), np.uint8)), cv2.imwrite(d + "/b/x.png", np.zeros((640, 640, 3), np.uint8))
        ds = DartsDataset(pd.DataFrame([{"img_folder": f, "img_name": "x.png", "xy": (CAL / 640).tolist()} for f in "ab"]), d, 640, train=True, turned=True)
        ds.most, ds.straight = 45, ("b",)
        torch.manual_seed(1)
        far = [max(abs(math.degrees(math.atan2(*((p := ds[i][1]["xy"][:4].numpy())[0] - p[1])[[0]], -(p[0] - p[1])[1]))) for _ in range(60)) for i in (0, 1)]
        assert far[0] > 35 and far[1] < 30, far


def test_dividing_by_board():
    names = [f"s_{i:05d}" for i in range(9)]
    labels = pd.DataFrame([{"img_folder": "s", "img_name": n + ".jpg", "xy": []} for n in names if n != "s_00004"])
    scenes = [{"name": n, "board": "abc"[i % 3]} for i, n in enumerate(names)]
    train, check, n = divide(labels, scenes, ["b"], ["c"])
    assert list(train.img_name) == ["s_00000.jpg", "s_00003.jpg", "s_00006.jpg"] and list(check.img_name) == ["s_00001.jpg", "s_00007.jpg"] and n["c"] == 3
    for wrong in ((["x"], []), (["b"], ["b"])):
        try: divide(labels, scenes, *wrong)
        except ValueError: continue
        raise AssertionError(wrong)


def test_scenes_of_real_boards():
    import scenes
    im = np.full((900, 1000, 3), 120, np.uint8)
    to = np.array([[1.8, 0.1, 480], [0.0, 1.9, 450], [0, 0, 1.0]])
    for k in range(20):
        a = np.radians(np.linspace(18 * k - 9, 18 * k + 9, 12))
        cv2.fillPoly(im, [np.int32(apply_h(to, [[0, 0]] + [[170 * math.sin(t), -170 * math.cos(t)] for t in a]))], (170, 200, 220) if k % 2 else (30, 30, 30))
    cal = apply_h(to, MM)
    with tempfile.TemporaryDirectory() as d:
        scenes.W, before = d + "/", scenes.W
        scenes.photo.cache_clear()
        cv2.imwrite(d + "/b.png", im)
        p = dict(id="b", board="b", file="b.png", cal=cal.tolist(), im=cal.tolist(), mm=MM.tolist(), centre=[500, 450], long=1000, lamp=dict(kind="lamp", angle=0, aside=500, height=700, size=60, ambient=0.3))
        one, same, other = scenes.scene("t", 4, p, 1, "train"), scenes.scene("t", 4, p, 1, "train"), scenes.scene("t", 5, p, 1, "train")
        assert json.dumps(one) == json.dumps(same) and json.dumps(one) != json.dumps(other), "a picture is fixed by its number and the seed"
        many = [scenes.scene("t", i, p, 1, "train") for i in range(300)]
        assert 25 <= sum(not s["darts"] for s in many) <= 65
        for s in many[:60]:
            c = np.array(s["xy"][:4])
            tips = apply_h(homography(c, MM), s["xy"][4:]) if s["darts"] else []
            assert all(np.allclose([t[0], -t[1]], [x["x"], x["y"]], atol=1e-3) for t, x in zip(tips, s["darts"])), "the label is where the dart is"
        assert {x["shape"] for i in range(40) for x in scenes.scene("t", i, p, 1, "check")["darts"]} == {"fantail", "heart"}, "other flights to test with"
        s = next(s for s in many if s["darts"] and scenes.on_photo(s, p))
        back = scenes.cut_of(s, p)
        x, y = np.array(s["xy"][0]) * 800
        g = back[int(y) + 12, int(x) - 12:int(x) + 13].mean(1)
        assert abs(int(g[0]) - int(g[-1])) > 60, "the cut has the 5/20 wire where the label says"
        assert not scenes.on_photo(dict(s, cut=[s["cut"][0], 5000, 0]), p)
        # Without darts or shadow, paste.py leaves the photo as it is.
        from paste import paste
        s = scenes.files(dict(s, darts=[]), p, d + "/")
        got = paste(s, back, np.zeros((800, 800, 4), np.float32), np.ones((800, 800), np.float32), np.ones((800, 800), np.float32))
        assert np.abs(got.astype(int) - back).max() <= 1
        scenes.W = before


if __name__ == "__main__":
    tests = [(k, f) for k, f in list(globals().items()) if k.startswith("test_")]
    for k, f in tests:
        f()
        print("ok", k)
    print(len(tests), "tests pass")
