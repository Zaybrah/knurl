"""No dart in a photo is drawn past its mark: the board hides the part of the point that is inside it. Run: python test_mark.py

It needs Blender, in BLENDER or where make.py looks for it, and takes about a minute. Without Blender it says so and tests nothing.
"""
import json
import math
import os
import subprocess
import sys
import tempfile

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.join(HERE, "made_up"), os.path.join(HERE, "real_boards")]
from board import calibration_points_mm
from on_darts import places

BLENDER = os.environ.get("BLENDER", "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe")
SIDE, FOCAL = 800, 1900.0
LOOK = {"yaw": 0.0, "pitch": 10.0, "roll": 45.0, "depth": 9.0, "point": 32.0, "barrel": 45.0, "barrel_r": 3.5, "barrel_col": [0.5, 0.5, 0.5], "metal": 1.0, "taper": "straight",
        "rings": 0, "shaft": 30.0, "shaft_r": 2.2, "shaft_col": [0.1, 0.1, 0.1], "shaft_metal": 0.0, "shape": "slim", "flight_len": 30.0, "flight_w": 15.0, "rough": 0.5,
        "alpha": 1.0, "bend": [[0, 0, 0, 0]] * 4, "point_dark": False}


def scene(tilt, side, name):
    """Three darts that don't cover each other, seen by a camera that is tilted by so many degrees. In the way that scenes.py writes it down."""
    t, b = math.radians(tilt), math.radians(side)
    eye = 1000 * np.array([math.sin(t) * math.sin(b), math.sin(t) * math.cos(b), math.cos(t)])
    z = -eye / np.linalg.norm(eye)
    x = np.cross(z, [0, 1, 0])
    x /= np.linalg.norm(x)
    R = np.stack([x, np.cross(z, x), z])
    K = np.array([[FOCAL, 0, SIDE / 2], [0, FOCAL, SIDE / 2], [0, 0, 1]])
    darts = [dict(LOOK, x=float(px), y=float(py)) for px, py in ((-90, 40), (60, 70), (-50, -95))]
    s = {"name": name, "K": K.tolist(), "R": R.tolist(), "t": (-R @ eye).tolist(), "darts": darts, "fit_px": 0.1, "ambient": 0.3, "seed": 7,
         "lamp": {"kind": "lamp", "angle": 20, "aside": 600, "height": 1200, "size": 60, "ambient": 0.3}}
    mm = calibration_points_mm()
    s["xy"] = (see(s, np.vstack([np.c_[mm[:, 0], -mm[:, 1], np.zeros(4)], [[d["x"], d["y"], 0] for d in darts]])) / SIDE).tolist()
    return s


def see(s, p):
    q = (np.asarray(p, float).reshape(-1, 3) @ np.array(s["R"]).T + s["t"]) @ np.array(s["K"]).T
    return q[:, :2] / q[:, 2:]


def along(s, alpha):
    """How much of a dart is seen on the line of its point: just before the mark, and past it up to where the point ends inside the board."""
    before, past = [], []
    for d in s["darts"]:
        tip = np.array([d["x"], d["y"], 0.0])
        axis = places(d)[0] - tip
        axis /= np.linalg.norm(axis)
        mark, end, front = see(s, [tip, tip - axis * d["depth"], tip + axis * 8])
        way = (end - mark) / np.linalg.norm(end - mark)
        for k in np.arange(2.0, np.linalg.norm(end - mark), 1.0):
            past.append(alpha[tuple((mark + way * k).round().astype(int)[::-1])])
        before += [alpha[tuple((mark + (front - mark) * k).round().astype(int)[::-1])] for k in (0.5, 0.75, 1.0)]
    return np.array(before), np.array(past)


def render(folder, scenes, *more):
    os.makedirs(folder)
    for s in scenes:
        cv2.imwrite(f"{folder}/{s['name']}-board.png", np.full((1024, 1024, 3), 90, np.uint8))
        for j in range(len(s["darts"])):
            cv2.imwrite(f"{folder}/{s['name']}-flight{j}.png", np.full((64, 256, 3), (30, 40, 200), np.uint8))
    json.dump(scenes, open(folder + "/job.json", "w"))
    r = subprocess.run([BLENDER, "-b", "--factory-startup", "-P", os.path.join(HERE, "real_boards/render.py"), "--", folder, "CPU", *more], capture_output=True, text=True)
    assert f"DONE {len(scenes)}" in r.stdout, r.stdout[-1500:] + r.stderr[-1500:]
    return [np.load(f"{folder}/{s['name']}.npz")["dart"][..., 3].astype(float) for s in scenes]


def test_no_dart_is_drawn_past_its_mark():
    scenes = [scene(50, 200, "low"), scene(35, 110, "aside")]
    with tempfile.TemporaryDirectory() as d:
        right, old = render(d + "/right", scenes), render(d + "/old", scenes, "inside")
    for s, a, b in zip(scenes, right, old):
        before, past = along(s, a)
        assert len(past) > 12 and before.min() > 0.5 and past.max() < 0.05, (s["name"], before.round(2), past.round(2))
        # The other way is the one of 0.5.0, and shows that this would be seen.
        before, past = along(s, b)
        assert before.min() > 0.5 and np.median(past) > 0.3, (s["name"], past.round(2))
        # Nothing else changes: outside the surroundings of the marks the two are the same dart.
        away = np.min([np.hypot(*(np.mgrid[0:SIDE, 0:SIDE][::-1] - np.array(p)[:, None, None] * SIDE)) for p in s["xy"][4:]], axis=0) > 25
        assert np.abs(a - b)[away].max() < 0.2 and np.abs(a - b)[away].mean() < 1e-3


if __name__ == "__main__":
    if not os.path.exists(BLENDER):
        sys.exit(f"NOT TESTED: no Blender at {BLENDER}")
    test_no_dart_is_drawn_past_its_mark()
    print("ok test_no_dart_is_drawn_past_its_mark")
