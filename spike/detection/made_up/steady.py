"""How a model does on one set of made-up pictures, and how steady it is over several looks at the same picture.

usage: steady.py <set> <model.onnx> [--pictures 200] [--looks 24] [--out file.json]

A look is the same picture with its own small shift, exposure, noise and JPEG, as from a phone on a stand. Every model
gets the same looks. A dart "drops out" when it is missing in 5 looks in a row or more, also when it is never seen.
"""
import argparse, json, os, sys
import cv2
import numpy as np
import pandas as pd
from scipy.optimize import linear_sum_assignment

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from board import apply_h, calibration_points_mm, decode, homography
from dataset import DartsDataset
from evaluate import CAL_THRESH, MATCH_PX, evaluate_outputs, run_onnx

W = os.environ.get("KNURL_MADE_UP", os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../../knurl-work/synth")).replace("\\", "/") + "/"
SIZE, ROW = 640, 5
CLOSE_MM, CLOSE_CONF = 10, .65  # matchRadiusMm and closeMinConfidence in packages/protocol/src/turn-tracker.ts


def as_page(r):
    """The strongest three tips after what the page leaves out: a weak one beside a surer one, often its flight or barrel."""
    if not len(r["darts"]) or r["cal_conf"].min() < CAL_THRESH: return r
    mm = apply_h(homography(r["cal"], calibration_points_mm()), r["darts"]); kept = []
    for j in np.argsort(-r["conf"], kind="stable"):
        if r["conf"][j] >= CLOSE_CONF or all(np.hypot(*(mm[i] - mm[j])) > CLOSE_MM for i in kept): kept.append(int(j))
    return dict(r, darts=r["darts"][kept[:3]], conf=r["conf"][kept[:3]])


def look(im, rng):
    s, (x, y) = rng.uniform(.994, 1.006), rng.uniform(-1.5, 1.5, 2); k = SIZE / im.shape[0] * s; c = im.shape[0] / 2
    m = np.array([[k, 0, SIZE / 2 - c * k + x], [0, k, SIZE / 2 - c * k + y]])
    v = cv2.warpAffine(im, m, (SIZE, SIZE), flags=cv2.INTER_AREA).astype(np.float32) * rng.uniform(.95, 1.05) + rng.normal(0, rng.uniform(1.5, 5), (SIZE, SIZE, 3))
    v = cv2.imdecode(cv2.imencode(".jpg", np.clip(v, 0, 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, 82])[1], cv2.IMREAD_COLOR)
    return cv2.cvtColor(v, cv2.COLOR_BGR2RGB), m


def longest(missing):
    best = now = 0
    for m in missing: now = now + 1 if m else 0; best = max(best, now)
    return best


def main():
    import onnxruntime as ort

    ap = argparse.ArgumentParser()
    ap.add_argument("set"); ap.add_argument("onnx"); ap.add_argument("--pictures", type=int, default=200); ap.add_argument("--looks", type=int, default=24)
    ap.add_argument("--threads", type=int, default=6); ap.add_argument("--out")
    a = ap.parse_args()
    df = pd.read_pickle(f"{W}{a.set}.pkl"); df["xy"] = df.xy.map(lambda v: np.array(v, float)); has = df.xy.map(len) > 4
    res = {}
    for name, part in (("all", df), ("with darts", df[has]), ("empty", df[~has])):
        tips = run_onnx(a.onnx, DartsDataset(part.reset_index(drop=True), W + "images", SIZE), threads=a.threads, max_darts=12)[0]
        for how, records in ((name, [dict(t, darts=t["darts"][:3], conf=t["conf"][:3]) for t in tips]), (name + ", as the page counts", [as_page(t) for t in tips])):
            r = evaluate_outputs(records)
            res[how] = {"pictures": r["images"], "darts": r["darts"], "right": int(r["per_dart_correct"]), "missed": r["missed_darts"], "false": r["extra_darts"], "boards_not_found": r["boards_not_found"], "false_per_100": 100 * r["extra_darts"] / max(1, r["images"])}
    so = ort.SessionOptions(); so.intra_op_num_threads = a.threads
    sess = ort.InferenceSession(a.onnx, so, providers=["CPUExecutionProvider"])
    s = {"pictures": 0, "looks": a.looks, "darts": 0, "drop_out": 0, "never_seen": 0, "always_seen": 0, "seen_share": 0., "strong_share": 0.}
    for i, row in enumerate(df[has].head(a.pictures).itertuples()):
        im = cv2.imread(f"{W}images/{row.img_folder}/{row.img_name}"); tips = row.xy[4:] * im.shape[0]; conf = np.zeros((a.looks, len(tips)))
        for n in range(a.looks):
            v, m = look(im, np.random.default_rng((i, n))); at = tips @ m[:, :2].T + m[:, 2]
            peaks, off = sess.run(None, {"image": v.astype(np.float32).transpose(2, 0, 1)[None] / 255}); _, cal, got, c = decode(peaks[0], off[0], 4, .3)
            if cal.min() < CAL_THRESH or not len(got): continue
            d = np.linalg.norm(at[:, None] - got[None], axis=2)
            for g, p in zip(*linear_sum_assignment(np.where(d > MATCH_PX, 1e6, d))):
                if d[g, p] <= MATCH_PX: conf[n, g] = c[p]
        s["pictures"] += 1
        for g in range(len(tips)):
            seen = conf[:, g] > 0; s["darts"] += 1; s["drop_out"] += longest(~seen) >= ROW; s["never_seen"] += not seen.any(); s["always_seen"] += bool(seen.all())
            s["seen_share"] += seen.mean(); s["strong_share"] += (conf[:, g] >= .5).mean()
    for k in ("seen_share", "strong_share"): s[k] = float(s[k] / max(1, s["darts"]))
    res["steady"] = {k: int(v) if isinstance(v, (bool, np.integer)) else v for k, v in s.items()}
    for k, v in res.items(): print(k, {x: round(y, 3) if isinstance(y, float) else y for x, y in v.items()}, flush=True)
    if a.out: json.dump(res, open(a.out, "w"), indent=1)


if __name__ == "__main__":
    main()
