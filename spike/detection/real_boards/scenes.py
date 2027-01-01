"""Made-up darts in photos of real, empty boards: which photo, the camera, the light and the darts.

usage: scenes.py <set> <number of pictures> <seed> [--backs backs] [--kind train|check] [--empty 0.15]

Reads <KNURL_REAL>/<backs>.json with the photos, and writes <KNURL_REAL>/<set>/scenes.json. That is the whole recipe: every
picture has its own seed, so the pictures that make.py renders from it are fixed. `check` has other flight shapes, colours
and words than `train`, for pictures to test with.
"""
import argparse, functools, hashlib, json, math, os, sys
import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "..")]
import flights
from board import apply_h, calibration_points_mm, homography

W = os.environ.get("KNURL_REAL", os.path.join(HERE, "../../../../knurl-work/real")).replace("\\", "/") + "/"
SIDE, MM = 800, calibration_points_mm()
CREAM = np.array([.42, .57, .68])  # a light segment, blue green red
GEN = open(os.path.join(HERE, "../made_up/gen.py"), encoding="utf8").read()
EMPTY, LOOSE = .15, .3  # pictures without darts; and of those with darts, how many have them spread out as in gen.py


class Dice:
    """Everything random in one picture. The looks of a dart and the loose places come from gen.py."""

    def __init__(self, seed, i, kind):
        self.rng = rng = np.random.default_rng((seed, i)); self.kind = kind
        self.U = lambda a, b: float(rng.uniform(a, b)); self.pick = lambda v, p=None: v[int(rng.choice(len(v), p=p))]
        self.gen = {"rng": rng, "U": self.U, "pick": self.pick, "np": np, "math": math, "WORN": False, "kind": kind}
        exec(GEN[GEN.index("SHAPES = {"):GEN.index("def scene(")], self.gen)

    def dart(self):
        d = self.gen["look_of_darts"](); d["rings"] = int(self.rng.integers(5, 16)); d["flight_w"] = max(d["flight_w"], 17.)
        d["alpha"] = self.pick([1.0, self.U(.6, .92)], [.97, .03])
        d["shape"] = self.pick(["standard", "slim", "pear", "kite"], [.56, .2, .18, .06]) if self.kind == "train" else self.pick(["fantail", "heart"])
        return d

    def turn(self):
        """Where a player throws: at a treble, the bull or a double, with a spread."""
        U, pick, rng = self.U, self.pick, self.rng; at = lambda r, d: np.array([r * math.sin(math.radians(d)), r * math.cos(math.radians(d))]); n = pick([1, 2, 3], [.12, .2, .68])
        aim = pick([at(103, 0), at(103, 198), at(103, 162), at(103, U(0, 360)), np.zeros(2), at(165, 18 * int(rng.integers(20)))], [.42, .12, .08, .1, .1, .18]); s = pick([9, 16, 26], [.3, .45, .25]); out = []
        while len(out) < n:
            p = (aim if rng.random() < .9 else at(165, 18 * int(rng.integers(20)))) + rng.normal(0, s, 2)
            if np.hypot(*p) < (172 if rng.random() < .93 else 215) and all(np.hypot(*(p - q)) > 3.2 for q in out): out.append([float(p[0]), float(p[1])])
        return out

    def loose(self):
        while True:
            p = self.gen["tips"]()
            if p and all(np.hypot(*q) < 222 for q in p): return p


@functools.lru_cache(maxsize=None)
def camera(key):
    """The camera that sees the board like this. Straight on, the focal length can't be told, so it stays near that of a phone."""
    p = json.loads(key); im, mm = np.array(p["im"], np.float64), np.array(p["mm"], np.float64); o = np.c_[mm[:, 0], -mm[:, 1], np.zeros(len(mm))]; best = None
    for f in np.geomspace(.45, 3, 50) * p["long"]:
        A = np.array([[f, 0, p["centre"][0]], [0, f, p["centre"][1]], [0, 0, 1]])
        _, rs, ts, es = cv2.solvePnPGeneric(o, im, A, None, flags=cv2.SOLVEPNP_IPPE)
        for r, t, e in zip(rs, ts, es.ravel()):
            if (-cv2.Rodrigues(r)[0].T @ t.ravel())[2] <= 0: continue
            cost = (float(e) / p["long"] * 1500) ** 2 + .05 * math.log(f / (.8 * p["long"])) ** 2
            if best is None or cost < best[0]: best = (cost, float(e), A, cv2.Rodrigues(r)[0], t.ravel())
    return best[1:]


@functools.lru_cache(maxsize=8)
def photo(file): return cv2.imread(W + file)


def cut_of(s, p):
    """The 800 x 800 cut that the camera page would make of the photo, black where the photo ends."""
    k, x0, y0 = s["cut"]; im = photo(p["file"])
    if k < .8: im = cv2.GaussianBlur(im, (0, 0), .42 / k)
    return cv2.warpAffine(im, np.array([[k, 0, -x0 * k], [0, k, -y0 * k]]), (SIDE, SIDE), flags=cv2.INTER_AREA if k < 1 else cv2.INTER_CUBIC, borderMode=cv2.BORDER_CONSTANT)


def light(im, cal):
    """How bright the light segments are over the board, per colour: the light of the photo."""
    lin = (cv2.GaussianBlur(im, (0, 0), 1.5).astype(np.float64) / 255) ** 2.2; to = homography(MM, cal); at, col = [], []
    for k in range(1, 20, 2):
        for r in (35, 50, 65, 80, 118, 130, 142, 152):
            for d in (-5, 0, 5):
                a = math.radians(18 * k + d); q = [r * math.sin(a), -r * math.cos(a)]; x, y = apply_h(to, [q])[0].round().astype(int)
                if 0 <= x < SIDE and 0 <= y < SIDE: at.append(q); col.append(lin[y, x][::-1])
    at, col = np.array(at) / 170, np.maximum(np.array(col), 1e-4); keep, lum = np.ones(len(at), bool), np.log(col.mean(1)); F = shape(at)
    for _ in range(4): e = lum - F @ np.linalg.lstsq(F[keep], lum[keep], rcond=None)[0]; d = np.std(e[keep]) + 1e-6; keep = (e < 2.5 * d) & (e > -2 * d)
    return [np.linalg.lstsq(F[keep], np.log(col[keep, i]), rcond=None)[0].tolist() for i in range(3)]


def shape(q): return np.stack([np.ones(len(q)), q[:, 0], q[:, 1], q[:, 0] ** 2, q[:, 0] * q[:, 1], q[:, 1] ** 2], 1)


def scene(name, i, p, seed, kind, empty=EMPTY):
    g = Dice(seed, i, kind); rng, U, pick = g.rng, g.U, g.pick; cal = np.array(p["cal"], float); key = json.dumps({k: p[k] for k in ("im", "mm", "centre", "long")}); err, A, R, t = camera(key)
    bull = apply_h(homography(MM, cal), [[0, 0]])[0]; s = np.linalg.norm(cal - bull, axis=1).max() / .377 / U(.88, 1.1); x0, y0 = bull - s / 2 + np.array([U(-.03, .03), U(-.03, .03)]) * s; k = SIDE / s
    cal = (cal - [x0, y0]) * k; to = homography(MM, cal); eye = -R.T @ t; darts, look, lean = [], g.dart(), (U(-12, 12), U(-2, 22))
    tight = rng.random() >= LOOSE; pts = [] if rng.random() < empty else g.turn() if tight else g.loose(); wear = pick([U(.1, .5), U(.5, 1.2), U(1.2, 2.2)], [.35, .45, .2]); sway = 4 if tight else 8
    for q in pts:
        own = rng.random() >= .95; d = dict(g.dart() if own else look); d.update(x=q[0], y=q[1], yaw=lean[0] + float(rng.normal(0, sway)), pitch=lean[1] + float(rng.normal(0, sway)), roll=U(0, 90), depth=U(3, 9), print=len(darts) if own else 99, wear=int(rng.integers(1 << 31)))
        # Not one wing is quite flat or quite in its place: how far each bends, and in which way.
        d["bend"] = [[float(rng.normal(0, .5 + .7 * wear)), float(rng.normal(0, .6 + .8 * wear)), float(rng.normal(0, .3 + .5 * wear)), float(rng.normal(0, 2.5 + 2 * wear))] for _ in range(4)]; darts.append(d)
    tips = apply_h(to, [[d["x"], -d["y"]] for d in darts]) if darts else np.zeros((0, 2)); S = np.array([[k, 0, -x0 * k], [0, k, -y0 * k], [0, 0, 1.]])
    return dict(name=f"{name}_{i:05d}", photo=p["id"], board=p["board"], cut=[k, x0, y0], K=(S @ A).tolist(), R=R.tolist(), t=t.tolist(), fit_px=round(err * k, 2), tilt=round(math.degrees(math.acos(eye[2] / np.linalg.norm(eye))), 1), scale=round(1 / k, 3),
                darts=darts, worn=round(wear, 2), kind=kind, xy=(np.vstack([cal, tips]) / SIDE).tolist(), lamp=p["lamp"], aged=p.get("aged", 1), wall=p.get("wall", False), seed=int(rng.integers(1 << 31)))


def on_photo(s, p):
    """Whether every tip is on the photo itself, and not in the black around it."""
    h, w = photo(p["file"]).shape[:2]; k, x0, y0 = s["cut"]
    return all(2 < x * SIDE / k + x0 < w - 2 and 2 < y * SIDE / k + y0 < h - 2 and 0 < x < 1 and 0 < y < 1 for x, y in s["xy"][4:])


def files(s, p, out):
    """What Blender and paste.py need of one picture: the cut, the board from the front without its light, and the flights."""
    back = cut_of(s, p); cal = np.array(s["xy"][:4]) * SIDE; s["field"] = light(back, cal); cv2.imwrite(f"{out}{s['name']}.png", back)
    if not s["darts"]: return s
    face = cv2.warpPerspective(back, np.array([[1024 / 1400, 0, 512], [0, 1024 / 1400, 512], [0, 0, 1.]]) @ homography(cal, MM), (1024, 1024), flags=cv2.INTER_AREA, borderMode=cv2.BORDER_CONSTANT, borderValue=(90, 90, 90))
    lin = (face / 255.) ** 2.2 * CREAM / np.maximum(np.exp([c[0] for c in s["field"]])[::-1], 1e-3); cv2.imwrite(f"{out}{s['name']}-board.png", (np.clip(lin, .02, .8) ** (1 / 2.2) * 255).astype(np.uint8))
    for j, d in enumerate(s["darts"]): print_ = flights.design(np.random.default_rng((s["seed"], d["print"])), d["flight_col"], d["flight_col2"], s["kind"]); cv2.imwrite(f"{out}{s['name']}-flight{j}.png", flights.worn(np.random.default_rng(d["wear"]), print_, s["worn"])[..., ::-1])
    return s


def refuse_test_photos(P, folder):
    """Photos that are only for testing never get a ring or a dart: <KNURL_REAL>/test-only.json has their SHA-256."""
    if not os.path.exists(folder + "test-only.json"): return
    never = {x["sha256"]: x["name"] for x in json.load(open(folder + "test-only.json", encoding="utf8"))}
    bad = [never[h] for p in P if (h := hashlib.sha256(open(folder + p["file"], "rb").read()).hexdigest()) in never]
    if bad: sys.exit(f"only for testing: {', '.join(bad)}")


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("set"); ap.add_argument("pictures", type=int); ap.add_argument("seed", type=int); ap.add_argument("--backs", default="backs"); ap.add_argument("--kind", default="train", choices=["train", "check"]); ap.add_argument("--empty", type=float, default=EMPTY, help="the share of pictures without darts"); a = ap.parse_args()
    P = json.load(open(f"{W}{a.backs}.json", encoding="utf8")); every = [j for j, p in enumerate(P) for _ in range(p["pictures"])]
    if a.kind == "train": refuse_test_photos(P, W)
    if a.pictures > len(every): sys.exit(f"at most {len(every)} pictures from these photos")
    # Mixed, so that any number from the start has every photo in its share.
    order = np.random.default_rng(a.seed).permutation(every)[:a.pictures]; out, again = [], 0
    for i, j in enumerate(order):
        for n in range(50):
            s = scene(a.set, i, P[j], a.seed + n * 1000003, a.kind, a.empty)
            if on_photo(s, P[j]): break
            again += 1
        else: sys.exit(f"{P[j]['id']}: no place for the darts")
        out.append(s)
    if max(s["fit_px"] for s in out) > 2.5: sys.exit(f"the camera doesn't fit {sorted({s['photo'] for s in out if s['fit_px'] > 2.5})}")
    os.makedirs(W + a.set, exist_ok=True); json.dump(out, open(f"{W}{a.set}/scenes.json", "w"))
    print(a.set, len(out), "pictures,", len({s["photo"] for s in out}), "photos,", len({s["board"] for s in out}), "boards,", sum(len(s["darts"]) for s in out), "darts,", sum(not s["darts"] for s in out), "without darts,", again, "drawn again")


if __name__ == "__main__":
    main()
