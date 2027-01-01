"""When a second dart lands beside the first, does the page count it? And does the model still see the first one?

usage: measure_pairs.py <model.onnx> <out.json> --sets made,deepdarts [--looks 8] [--threads 6] [--until <seconds since 1970>]

Every pair is looked at `looks` times: the same small shift, exposure, noise and JPEG for both pictures and for every model. The
shift goes over one whole cell of the model (4 pixels), because the same dart can be lost in one cut of the picture and not in
the next. Writes what was seen in every look; compare_pairs.py decides what counts.

made: the pairs of make_pairs.py, in KNURL_MADE_UP/pairs-made. deepdarts: the 18 times in the validation series of DeepDarts that a
dart landed within 10 mm of one that was there. That needs KNURL_DATA, the folder with labels.pkl and cropped_images.
"""
import argparse, json, os, sys, time
import cv2
import numpy as np
import pandas as pd
from scipy.optimize import linear_sum_assignment

HERE = os.path.dirname(os.path.abspath(__file__)).replace("\\", "/")
sys.path[:0] = [HERE + "/../made_up", HERE + "/.."]
from board import apply_h, calibration_points_mm, decode, homography

W, DATA = (os.environ.get(k, "").replace("\\", "/") + "/" for k in ("KNURL_MADE_UP", "KNURL_DATA"))
SIZE, SEEN, WEAK, BOARD, SAME_MM, MM = 640, .30, .10, .2, 4.0, calibration_points_mm()  # a point counts from 0.30, as on the page


def cut(im, i, n):
    """Look n at pair i. The same numbers for both pictures of the pair."""
    rng = np.random.default_rng((77, i, n)); s, (x, y) = rng.uniform(.994, 1.006), rng.uniform(-2, 2, 2); k = SIZE / im.shape[0] * s; c = im.shape[0] / 2
    m = np.array([[k, 0, SIZE / 2 - c * k + x], [0, k, SIZE / 2 - c * k + y]])
    v = cv2.warpAffine(im, m, (SIZE, SIZE), flags=cv2.INTER_AREA).astype(np.float32) * rng.uniform(.95, 1.05) + rng.normal(0, rng.uniform(1, 3), (SIZE, SIZE, 3))
    v = cv2.imdecode(cv2.imencode(".jpg", np.clip(v, 0, 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, 82])[1], cv2.IMREAD_COLOR)
    return cv2.cvtColor(v, cv2.COLOR_BGR2RGB), m


def plain(im): return cv2.cvtColor(cv2.resize(im, (SIZE, SIZE), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB), np.array([[SIZE / im.shape[1], 0, 0], [0, SIZE / im.shape[0], 0.]])


def run(sess, v): return sess.run(None, {"image": v.astype(np.float32).transpose(2, 0, 1)[None] / 255})


def points(got, m, cal, tips):
    """What the model says of each tip, and which other points count as seen. None: no board.

    A point belongs to a tip within 4 mm of it by the true board points. Where it is, for the page, goes by the model's own."""
    own_cal, found, at_px, conf = decode(got[0][0], got[1][0], 4, WEAK, 12)
    if found.min() < BOARD: return None
    to_mm = homography(cal @ m[:, :2].T + m[:, 2], MM); at = apply_h(to_mm, tips @ m[:, :2].T + m[:, 2]); n = len(at_px); by = apply_h(to_mm, at_px) if n else np.zeros((0, 2)); own = apply_h(homography(own_cal, MM), at_px) if n else np.zeros((0, 2)); sure, place, used = [0.] * len(at), [None] * len(at), set()
    # First the points that count, one point for one tip. Then the weak ones, for tips that have none.
    for low, high in ((SEEN, 9), (WEAK, SEEN)):
        js = [j for j in range(n) if low <= conf[j] < high]; gs = [g for g in range(len(at)) if not sure[g]]
        if not js or not gs: continue
        d = np.linalg.norm(at[gs][:, None] - by[js][None], axis=2)
        for a, b in zip(*linear_sum_assignment(np.where(d > SAME_MM, 1e6, d))):
            if d[a, b] <= SAME_MM: sure[gs[a]] = round(float(conf[js[b]]), 3); place[gs[a]] = own[js[b]]; used.add(js[b])
    # Of a false point: how sure, and how far the nearest surer point is that is seen too.
    other = [[round(float(conf[j]), 3), round(min([float(np.hypot(*(own[j] - own[k]))) for k in range(n) if conf[k] > conf[j]], default=999.), 1)] for j in range(n) if conf[j] >= SEEN and j not in used]
    return sure, place, other


def covered(a, b, cal, tip):
    """The part of the 2.5 mm around the first tip that the second dart changes: it lies in front of it, or its shadow falls there."""
    to_mm = homography(cal, MM); h, w = a.shape[:2]; x, y = tip; q = 14; X, Y = np.meshgrid(np.arange(max(0, int(x) - q), min(w, int(x) + q)), np.arange(max(0, int(y) - q), min(h, int(y) + q)))
    at = np.stack([X.ravel(), Y.ravel()], 1); inside = np.linalg.norm(apply_h(to_mm, at) - apply_h(to_mm, [tip]), axis=1) <= 2.5; at = at[inside]
    return float((np.abs(a[at[:, 1], at[:, 0]].astype(float) - b[at[:, 1], at[:, 0]]).mean(1) > 25).mean())


def pair(name, about, A, B, xa, xb, one, first, second):
    """`one`: which tip of picture A is the first dart. `first`, `second`: which of picture B."""
    way = xb[4 + second] - xb[4 + first]
    return dict(about, name=name, covered=round(covered(A, B, xa[:4], xa[4 + one]), 2), way=("right" if way[0] > 0 else "left") if abs(way[0]) > abs(way[1]) else ("below" if way[1] > 0 else "above"), work=(A, B, xa, xb, one, first, second))


def made_pairs(name):
    recipe = W + name + "/scenes.json"
    if not os.path.exists(f"{W}{name}.pkl"): sys.exit(f"{name}.pkl isn't there")
    about = {s["name"]: s["pair"] for s in json.load(open(recipe))}; xy = {r.img_name[:-4]: np.array(r.xy, float) for r in pd.read_pickle(f"{W}{name}.pkl").itertuples()}
    for n in sorted({x[:-2] for x in xy}):
        if n + "-a" not in xy or n + "-b" not in xy: continue  # one of the two couldn't be made
        A, B = (cv2.imread(f"{W}images/{name}/{n}-{e}.jpg") for e in "ab"); xa, xb = xy[n + "-a"] * A.shape[0], xy[n + "-b"] * A.shape[0]; assert np.abs(xa[:5] - xb[:5]).max() < .01 * A.shape[0], n
        yield pair(n, about[n + "-a"], A, B, xa, xb, 0, 0, 1)


def xy_of(r): return np.asarray(r.xy, float)[:, :2]


def deepdarts():
    """The darts of one photo are all in the next one too, within 6 mm, with one more, and that one is within 10 mm.

    Places are rounded to 0.1 mm, and the first dart is looked for in both photos where the label of the second photo has it."""
    from dataset import load_split
    for s in ("d1", "d2"):
        rows = list(load_split(DATA + "labels.pkl", s, "val").sort_values(["img_folder", "img_name"]).itertuples()); mm = [np.round(apply_h(homography(xy_of(r)[:4], MM), xy_of(r)[4:]), 1) if len(r.xy) > 4 else np.zeros((0, 2)) for r in rows]
        for p, q, a, b in zip(rows, rows[1:], mm, mm[1:]):
            if p.img_folder != q.img_folder or not len(a) or len(b) != len(a) + 1: continue
            D = np.linalg.norm(b[:, None] - a[None], axis=2); same = {int(D[:, j].argmin()): j for j in range(len(a)) if D[:, j].min() < 6}
            if len(same) != len(a): continue
            new = [i for i in range(len(b)) if i not in same][0]
            for i, j in same.items():
                gap = float(np.hypot(*(b[i] - b[new])))
                if gap > 10: continue
                A, B = (cv2.imread(f"{DATA}cropped_images/800/{r.img_folder}/{r.img_name}") for r in (p, q)); yield pair(f"{q.img_folder}/{q.img_name}/{i}", {"mm": round(gap, 2), "aside": False, "kind": "deepdarts", "before": f"{p.img_folder}/{p.img_name}", "places": [b[i].tolist(), b[new].tolist()]}, A, B, xy_of(p) * A.shape[0], xy_of(q) * B.shape[0], j, i, new)


def main():
    import onnxruntime as ort
    ap = argparse.ArgumentParser(); ap.add_argument("onnx"); ap.add_argument("out"); ap.add_argument("--sets", required=True); ap.add_argument("--looks", type=int, default=8); ap.add_argument("--threads", type=int, default=6); ap.add_argument("--until", type=float); a = ap.parse_args(); cv2.setNumThreads(1)
    so = ort.SessionOptions(); so.intra_op_num_threads = a.threads; sess = ort.InferenceSession(a.onnx, so, providers=["CPUExecutionProvider"]); rows = []; every = {"deepdarts": deepdarts, "made": lambda: made_pairs("pairs-made")}
    for kind in a.sets.split(","):
        for i, r in enumerate(every[kind]()):
            if a.until and time.time() > a.until: sys.exit("out of time, nothing written")
            A, B, xa, xb, one, first, second = r.pop("work"); r["looks"] = []
            for n in range(a.looks):
                (va, m), (vb, _) = cut(A, i, n), cut(B, i, n); p, q = points(run(sess, va), m, xa[:4], xa[4:]), points(run(sess, vb), m, xb[:4], xb[4:])
                if p is None or q is None: continue
                away = None if p[1][one] is None or q[1][second] is None else round(float(np.hypot(*(p[1][one] - q[1][second]))), 2)
                r["looks"].append({"alone": p[0][one], "first": q[0][first], "second": q[0][second], "away": away, "extra": p[2] + q[2]})
            if kind == "deepdarts":  # and one straight look: the surest point within 4 mm
                def near(im, xy, place):
                    v, m = plain(im); _, _, at, conf = decode(*(x[0] for x in run(sess, v)), 4, WEAK, 15); d = np.hypot(*(np.round(apply_h(homography(xy[:4] @ m[:, :2].T, MM), at), 1) - place).T) if len(at) else np.zeros(0); return round(float(max(conf[d <= SAME_MM], default=0)), 3)
                r["plain"] = [near(A, xa, r["places"][0]), near(B, xb, r["places"][0]), near(B, xb, r["places"][1])]
            rows.append(r)
    json.dump({"looks": a.looks, "pairs": rows}, open(a.out + ".tmp", "w")); os.replace(a.out + ".tmp", a.out); print(os.path.basename(a.out), len(rows), "pairs", flush=True)


if __name__ == "__main__":
    main()
