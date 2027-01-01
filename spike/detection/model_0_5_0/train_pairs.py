"""Recipes of close pairs to train on: three pictures with two darts 5 to 11 mm apart for every one with only the first dart.

usage: train_pairs.py made <name> <pairs> <seed>    after gen.py train <boards> <pairs> <seed> --name <name>
       train_pairs.py real <name> <pairs> <seed>    on the photos of KNURL_REAL/backs-pairs.json

The shapes, colours and words of darts are those of `train`, and the boards are others than in the check (make_pairs.py). The
photos of boards that are kept for tests are refused, by their SHA-256 in KNURL_REAL/test-only.json. photos.py leaves those for choosing
the round out of backs-pairs.json.
"""
import collections, copy, json, math, os, sys
import numpy as np
from make_pairs import beside, place, real, two
from board import apply_h, homography

ALONE = 3  # of every third pair the picture with only the first dart is there as well


def add(out, i, a, b):
    out.append(b)
    if i % ALONE == 0: out.append(a)


def made(name, n, seed):
    folder = f"{os.environ['KNURL_MADE_UP']}/{name}/".replace("\\", "/"); S = json.load(open(folder + "scenes.json")); out = []
    if len(S) != n or any("pair" in s for s in S): sys.exit(f"{name}/scenes.json isn't fresh from gen.py")
    for i, s in enumerate(S):
        g = real.Dice(seed, i, "train"); rng = g.rng; main = g.gen["look_of_darts"](); lean = (g.U(-14, 14), g.U(-6, 26))
        def dart(at): d = dict(main); d.update(x=at[0], y=at[1], yaw=lean[0] + float(rng.normal(0, 7)), pitch=lean[1] + float(rng.normal(0, 7)), roll=g.U(0, 90), depth=g.U(3, 9)); return d
        to = None
        while to is None: at = place(rng); to, d = beside(rng, i, at)
        aside = rng.random() < .5; s["tilt"] = g.U(26, 52) if aside else g.U(0, 28); s["side"] = (g.U(80, 150) if rng.random() < .5 else g.U(210, 280)) if aside else g.U(140, 220); s["dist"] = g.U(700, 1500)
        for l in s["lamps"]:
            if l.get("flash"): l["power"] = (s["dist"] / 1000) ** 2
        add(out, i, *two(s, dart(at), dart(to), {"mm": round(d, 2), "aside": aside, "kind": "made"}))
    json.dump(out, open(folder + "scenes.json", "w")); say(name, out, n)


def photos(name, n, seed):
    W = real.W; P = json.load(open(W + "backs-pairs.json", encoding="utf8"))
    if not os.path.exists(W + "test-only.json"): sys.exit("no test-only.json")
    real.refuse_test_photos(P, W); every = [j for j, p in enumerate(P) for _ in range(p["pictures"])]; out = []
    for i, j in enumerate(np.random.default_rng(seed).permutation(every)[:n]):
        p = P[j]
        for again in range(200):
            s = real.scene(name, i, p, seed + again * 1000003, "train", 0.0); g = real.Dice(seed + 7, i * 1000 + again, "train"); rng = g.rng; first = s["darts"][0]; at = (first["x"], first["y"]); to, d = beside(rng, i, at) if math.hypot(*at) < 166 else (None, None)
            if to is None: continue
            second = copy.deepcopy(first); second.update(x=to[0], y=to[1], yaw=first["yaw"] + float(rng.normal(0, 5)), pitch=first["pitch"] + float(rng.normal(0, 5)), roll=g.U(0, 90), depth=g.U(3, 9), wear=int(rng.integers(1 << 31))); second["bend"] = [[v + float(rng.normal(0, .4)) for v in w] for w in first["bend"]]
            a, b = two(s, first, second, {"mm": round(d, 2), "aside": s["tilt"] >= 27, "kind": "real"}); cal = np.array(s["xy"][:4]) * real.SIDE; to_px = homography(real.MM, cal)
            for q in (a, b): q["xy"] = (np.vstack([cal, apply_h(to_px, [[x["x"], -x["y"]] for x in q["darts"]])]) / real.SIDE).tolist()
            if real.on_photo(b, p) and s["fit_px"] <= 2.5: break
        else: sys.exit(f"{p['id']}: no place for a pair")
        add(out, i, a, b)
    os.makedirs(W + name, exist_ok=True); json.dump(out, open(f"{W}{name}/scenes.json", "w")); say(name, out, n)
    print("boards:", dict(collections.Counter(s["board"] for s in out)))


def say(name, out, n):
    b = [s for s in out if len(s["darts"]) == 2]; assert len(b) == n and all(5 <= math.hypot(s["darts"][0]["x"] - s["darts"][1]["x"], s["darts"][0]["y"] - s["darts"][1]["y"]) < 11 for s in b) and len({s["name"] for s in out}) == len(out)
    print(name, len(out), "pictures,", len(b), "with two darts,", sum(s["pair"]["aside"] for s in b), "of those from the side")


if __name__ == "__main__":
    {"made": made, "real": photos}[sys.argv[1]](sys.argv[2], int(sys.argv[3]), int(sys.argv[4]))
