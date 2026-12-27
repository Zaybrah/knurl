"""Whether a model finds the right wires on boards that are turned in the picture.

usage: turned.py <set> <model.onnx> [--turns=-30,-15,15,30] [--threads 6] [--out file.json]

A board is on the wrong wires when the points of the double and treble ring end up more than 5 mm from their place on
average. One segment further is 40 mm.
"""
import argparse, json, os, sys
import cv2
import numpy as np
import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from board import apply_h, calibration_points_mm, decode, homography
from evaluate import CAL_THRESH

W = os.environ.get("KNURL_MADE_UP", os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../../knurl-work/synth")).replace("\\", "/") + "/"
MM = calibration_points_mm()
RINGS = np.array([[r * np.sin(a), -r * np.cos(a)] for r in (107.4, 170) for a in np.radians(np.arange(9, 369, 18))])
SIZE = 640


def turn_of(cal, degrees):
    """Turns a picture around the bull, clockwise. `cal`: the four points in its pixels."""
    x, y = apply_h(homography(MM, cal), [[0, 0]])[0]
    return cv2.getRotationMatrix2D((float(x), float(y)), -degrees, 1)


def off_mm(found, true):
    """How far the points of the rings end up from their place, in mm on average, with the four points that were found."""
    return float(np.linalg.norm(apply_h(homography(found, MM), apply_h(homography(MM, true), RINGS)) - RINGS, axis=1).mean())


def measure(df, images, run, turns):
    """For each turn: how many boards, how many found, how many of those on the wrong wires. `run`: a picture to its four points, or None."""
    res = {t: [0, 0, 0] for t in turns}
    for r in df.itertuples():
        im = cv2.imread(f"{images}/{r.img_folder}/{r.img_name}"); h, w = im.shape[:2]; im = cv2.resize(im, (SIZE, SIZE), interpolation=cv2.INTER_AREA); cal = np.asarray(r.xy, float)[:4] * SIZE
        for t in turns:
            m = turn_of(cal, t); found = run(cv2.warpAffine(im, m, (SIZE, SIZE), flags=cv2.INTER_LINEAR)); res[t][0] += 1
            if found is not None: res[t][1] += 1; res[t][2] += off_mm(found, cal @ m[:, :2].T + m[:, 2]) > 5
    return res


def model(path, threads):
    import onnxruntime as ort

    so = ort.SessionOptions(); so.intra_op_num_threads = threads; sess = ort.InferenceSession(path, so, providers=["CPUExecutionProvider"])

    def run(im):
        peaks, off = sess.run(None, {"image": cv2.cvtColor(im, cv2.COLOR_BGR2RGB).astype(np.float32).transpose(2, 0, 1)[None] / 255}); cal, conf, _, _ = decode(peaks[0], off[0], 4, .3)
        return cal if conf.min() >= CAL_THRESH else None

    return run


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("set"); ap.add_argument("onnx"); ap.add_argument("--turns", default="-30,-15,15,30"); ap.add_argument("--threads", type=int, default=6); ap.add_argument("--out"); a = ap.parse_args()
    res = measure(pd.read_pickle(f"{W}{a.set}.pkl"), W + "images", model(a.onnx, a.threads), [int(t) for t in a.turns.split(",")])
    for t, (n, found, wrong) in res.items(): print(f"turned {t}: {n} boards, found {found}, on the wrong wires {wrong}")
    out = {"boards": sum(v[0] for v in res.values()), "found": sum(v[1] for v in res.values()), "wrong": sum(v[2] for v in res.values()), "turns": {str(k): v for k, v in res.items()}}; print("all", out["boards"], "found", out["found"], "wrong", out["wrong"])
    if a.out: json.dump(out, open(a.out, "w"))


if __name__ == "__main__":
    main()
