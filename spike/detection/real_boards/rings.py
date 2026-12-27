"""New photos of real boards with another, made-up number ring laid over their own.

usage: rings.py <name> <rings per photo> <seed> [--backs backs] [--boards list.json] [--kind train|check] [--kinds tabs,small]
                [--without id,id] [--shine] [--first n] [--workers 1]

Reads <KNURL_REAL>/<backs>.json, and writes the photos to <KNURL_REAL>/<name>/ and <KNURL_REAL>/<name>.json, in the same form.
So scenes.py --backs <name> can put darts in them, and make.py renders them, without knowing about the rings. The ring comes
from gen.py, and paste.py gives it the light, colour, softness and grain of the photo. Its black is that of the photo's own
board. When the numbers don't stand out in the finished photo, it draws another ring. Leave out photos with something in front of the board (--without): the ring would be drawn over it.
--shine: a second set, <name>-shine, of the same photos with the same rings. There a few pieces of wire on the playing field are
bent, shine and cast a shadow, as on old boards. A model takes those for a dart when it never saw them on an empty board. `check` has other typefaces and words
than `train`, for photos to test with. Every photo has its own seed.
"""
import argparse, json, math, os, sys
from concurrent.futures import ProcessPoolExecutor
from types import SimpleNamespace
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "..")]
import scenes
from board import apply_h, homography
from paste import contrast_of, paste
from scenes import GEN, MM, SIDE, refuse_test_photos

INNER, OUTER = 171.5, 223.  # mm: from just past the double ring to just inside the edge of the board
HALF, K = 232, 4.0
CLEAR = 60  # how much lighter or darker than what is around them the numbers have to be, of 255


def flat_ring(seed, kind="train", kinds=("tabs", "small"), black=None):
    """The ring from the front, as gen.py draws it: RGBA from 0 to 1, 2 pixels per mm, with what kind of ring it is, and where the numbers are.
    `black`: RGB, 0 to 255."""
    for n in range(200):
        rng = np.random.default_rng((*seed, n)); S = int(2 * HALF * K)
        g = {"rng": rng, "np": np, "math": math, "os": os, "cv2": cv2, "Image": Image, "ImageDraw": ImageDraw, "ImageFont": ImageFont, "kind": kind, "args": SimpleNamespace(rings="mixed"), "K": K, "HALF": HALF, "S": S, "C": S / 2}
        exec(GEN[GEN.index('F = "C:/Windows/Fonts/"'):GEN.index("def noise(")], g); exec(GEN[GEN.index("def noise("):GEN.index("def cracks(")], g)
        rim = g["colour"](g["pick"]([(22, 21, 22), (34, 32, 31), (48, 45, 42), (26, 26, 34)]), 4)
        if black is not None: rim = np.clip(np.array(black, np.float32) * g["U"](.6, 1.), 8, 110)
        pil = Image.new("RGBA", (S, S), (*map(int, rim), 255)); what, face = g["other_ring"](pil, rim, narrow=True)
        if what in kinds: break
    else: raise ValueError(f"no ring of the kinds {kinds}")
    pil.alpha_composite(face); im = np.array(pil.convert("RGB")).astype(np.float32); im += (g["noise"](1.2, 4 + .16 * float(rim.mean())) + g["noise"](9, 2 + .04 * float(rim.mean())))[..., None]
    a = np.clip(np.minimum(g["RAD"] - INNER, OUTER - g["RAD"]) + .5, 0, 1); im = np.clip(im / 255, 0, 1) ** 2.2
    return cv2.resize(np.dstack([im * a[..., None], a]).astype(np.float32), (4 * HALF, 4 * HALF), interpolation=cv2.INTER_AREA), what, cv2.resize(np.array(face)[..., 3].astype(np.float32) / 255, (4 * HALF, 4 * HALF), interpolation=cv2.INTER_AREA)


def shine(seed):
    """Bent, shining pieces of wire with their shadow, most of them near the bull and in the triple ring: RGBA like flat_ring."""
    rng = np.random.default_rng(seed); U = lambda a, b: float(rng.uniform(a, b)); big = 4; n = 4 * HALF * big; mm = 2 * big
    way = U(0, 2 * math.pi); far = U(.8, 2.6); light, dark = np.zeros((n, n), np.uint8), np.zeros((n, n), np.uint8)
    for _ in range(int(rng.integers(2, 8))):
        where, long = rng.random(), U(3, 13); bend, off, wide, strong = U(-1.6, 1.6), U(-1.2, 1.2), U(.45, 1.2), U(.55, 1)
        if where < .45: r0, a = pick_ring(rng, (15.9, 15.9, 6.35)), None
        elif where < .75: r0, a = pick_ring(rng, (99.4, 107.4)), None
        else: r0, a = U(18, 160), math.radians(18 * int(rng.integers(20)) + 9)
        t = np.linspace(-.5, .5, 14); curve = off + bend * (1 - 4 * t ** 2)
        if a is None and r0 > 10 and rng.random() < .5: a, r0 = math.radians(18 * int(rng.integers(20)) + 9), r0 + long / 2 - 2  # the end of a wire, at a ring; not in the bull, where it is too much like the point of a dart
        if a is None: at = U(0, 2 * math.pi) + t * long / r0; pts = np.c_[(r0 + curve) * np.sin(at), -(r0 + curve) * np.cos(at)]
        else: r = r0 + t * long; pts = np.c_[r * math.sin(a) + curve * math.cos(a), -r * math.cos(a) + curve * math.sin(a)]
        for m, move, w, s in ((dark, far, wide * 1.5, .75), (light, 0, wide, 1)):
            q = np.round((pts + HALF + move * np.array([math.sin(way), math.cos(way)])) * mm).astype(int); one = np.zeros_like(m); cv2.polylines(one, [q], False, int(255 * strong * s), max(1, round(w * mm)), cv2.LINE_AA); np.maximum(m, one, out=m)
    size = (4 * HALF, 4 * HALF); light, dark = (cv2.resize(cv2.GaussianBlur(m, (0, 0), big * .5), size, interpolation=cv2.INTER_AREA).astype(np.float32) / 255 for m in (light, dark)); a = light + dark * (1 - light)
    return np.dstack([np.repeat((light * U(.75, 1))[..., None], 3, 2) + .02 * (a - light)[..., None], a]).astype(np.float32)


def pick_ring(rng, radii): return radii[int(rng.integers(len(radii)))]


def over(top, under):
    """One layer on another, both RGBA with the colour times the alpha."""
    return top + under * (1 - top[..., 3:])


def cut_out(im, p):
    """The board with its ring in a cut of SIDE x SIDE: the cut, how it lies in the photo, how far it is enlarged, and the four points in it."""
    cal = np.array(p["cal"], float); bull = apply_h(homography(MM, cal), [[0, 0]])[0]; edge = [[OUTER * math.sin(t), OUTER * math.cos(t)] for t in np.linspace(0, 2 * math.pi, 60)]
    k = .47 * SIDE / np.linalg.norm(apply_h(homography(MM, cal), edge) - bull, axis=1).max(); A = np.array([[k, 0, SIDE / 2 - k * bull[0]], [0, k, SIDE / 2 - k * bull[1]]])
    soft = cv2.GaussianBlur(im, (0, 0), .42 / k) if k < .8 else im; return cv2.warpAffine(soft, A, (SIDE, SIDE), flags=cv2.INTER_AREA if k < 1 else cv2.INTER_CUBIC, borderMode=cv2.BORDER_CONSTANT), A, k, cal * k + A[:, 2]


def black_of(im, p):
    """What gen.py would call the black of this board: so that paste.py gives back the black that the photo has."""
    cut, _, _, at = cut_out(im, p); lin = (cut / 255.) ** 2.2; to = homography(MM, at); field = scenes.light(cut, at); v = []
    for k in range(0, 20, 2):
        for r in (118, 128, 138, 148):
            for d in (-5, 0, 5):
                q = [r * math.sin(math.radians(18 * k + d)), -r * math.cos(math.radians(18 * k + d))]; x, y = apply_h(to, [q])[0].round().astype(int)
                if 1 <= x < SIDE - 1 and 1 <= y < SIDE - 1: v.append(lin[y - 1:y + 2, x - 1:x + 2].mean((0, 1))[::-1] / np.exp(scenes.shape(np.array([q]) / 170)[0] @ np.array(field).T) / p.get("aged", 1))
    share = np.clip(np.median(v, 0), 1e-3, 1); e = (contrast_of(lin, at) - 1) * .5; share = share / share.mean() ** (e / (1 + e))
    return np.clip(share * scenes.CREAM[::-1], 0, 1) ** (1 / 2.2) * 255


def flat_to(at):
    """From the flat ring to the four points `at`."""
    return homography(np.array([[0, 0], [4 * HALF, 0], [4 * HALF, 4 * HALF], [0, 4 * HALF]], float), apply_h(homography(MM, at), [[-HALF, -HALF], [HALF, -HALF], [HALF, HALF], [-HALF, HALF]]))


def clear(im, p, numbers):
    """How much the numbers stand out in this photo, of 255: the middle one of the 20."""
    cut, _, _, at = cut_out(im, p); g = cv2.cvtColor(cut, cv2.COLOR_BGR2GRAY).astype(np.float32); to = flat_to(at); m = cv2.warpPerspective(numbers, to, (SIDE, SIDE), flags=cv2.INTER_AREA); v = []
    for k in range(20):
        x, y = apply_h(homography(MM, at), [[205 * math.sin(math.radians(18 * k)), -205 * math.cos(math.radians(18 * k))]])[0]; r = 22 * np.linalg.norm(at - [x, y], axis=1).max() / 340
        x0, x1, y0, y1 = (int(np.clip(q, 0, SIDE)) for q in (x - r, x + r, y - r, y + r)); a, b = m[y0:y1, x0:x1], g[y0:y1, x0:x1]
        if a.size and a.max() > .3: near = cv2.dilate(a, np.ones((9, 9))) - a > .2; ink = a >= .75 * a.max(); v.append(abs(float(b[ink].mean() - b[near].mean())) if near.any() else 0)
    return float(np.median(v)) if len(v) >= 10 else 0.


def lay(im, p, ring, seed, wires=None):
    """The photo with that ring, and with `wires` (see shine) on the playing field. The rest stays as it is, to the last bit."""
    if wires is not None: ring = over(wires, ring)
    cal = np.array(p["cal"], float); cut, A, k, at = cut_out(im, p)
    layer = cv2.warpPerspective(ring, flat_to(at), (SIDE, SIDE), flags=cv2.INTER_AREA)
    s = dict(seed=seed, xy=(at / SIDE).tolist(), field=scenes.light(cut, at), aged=p.get("aged", 1), darts=[], wall=False, scale=1 / k)
    got = paste(s, cut, layer, np.ones((SIDE, SIDE), np.float32), np.full((SIDE, SIDE), .5, np.float32))
    # Back into the photo, and only where the ring is.
    h, w = im.shape[:2]; mm = apply_h(homography(cal, MM), np.stack(np.meshgrid(np.arange(w), np.arange(h)), -1).reshape(-1, 2).astype(float)); r = np.hypot(mm[:, 0], mm[:, 1]).reshape(h, w)
    m = np.clip(np.minimum(r - INNER + 1.5, OUTER + 1.5 - r), 0, 1)
    if wires is not None: m = np.maximum(m, np.clip(4 * cv2.warpPerspective(cv2.dilate(wires[..., 3], np.ones((5, 5))), flat_to(cal), (w, h), flags=cv2.INTER_LINEAR), 0, 1) * (r < INNER))
    m = m[..., None]; back = cv2.warpAffine(got, cv2.invertAffineTransform(A), (w, h), flags=cv2.INTER_AREA if k > 1 else cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    return np.where(m > 0, np.clip(im * (1 - m) + back * m, 0, 255).round(), im).astype(np.uint8)


def make(job):
    """All rings of one photo: their entries, and what to say."""
    cv2.setNumThreads(1); W, i, p, a = job; im = cv2.imread(W + p["file"]); black = black_of(im, p); out, say = [], []
    for k in range(a.rings):
        file, seed = f"{a.name}/{p['id']}-{k}.png", a.seed * 1000 + 10 * i + k
        for again in range(40):
            ring, what, numbers = flat_ring((a.seed, i, k, again), a.kind, tuple(a.kinds.split(",")), black); new = lay(im, p, ring, seed); c = clear(new, p, numbers)
            if c >= CLEAR: break
        else: say.append(f"{p['id']}: no ring with numbers that stand out, left out"); continue
        cv2.imwrite(W + file, new); out.append(dict(p, id=f"{p['id']}-{k}", file=file, ring=what, clear=round(c)))
        if a.shine: cv2.imwrite(f"{W}{a.name}-shine/{p['id']}-{k}.png", lay(im, p, ring, seed, shine((a.seed, i, k, 1000))))
    return out, say


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("name"); ap.add_argument("rings", type=int); ap.add_argument("seed", type=int); ap.add_argument("--backs", default="backs"); ap.add_argument("--boards", help="a .json with a list `train`: only photos of those boards")
    ap.add_argument("--kind", default="train", choices=["train", "check"]); ap.add_argument("--kinds", default="tabs,small"); ap.add_argument("--without", default="", help="photos with something in front of the board"); ap.add_argument("--shine", action="store_true", help="also <name>-shine, with bent wires that shine"); ap.add_argument("--first", type=int, default=0, help="only so many photos"); ap.add_argument("--workers", type=int, default=1); a = ap.parse_args()
    W = scenes.W; P = json.load(open(f"{W}{a.backs}.json", encoding="utf8"))
    if a.boards: only = set(json.load(open(a.boards, encoding="utf8"))["train"]); P = [p for p in P if p["board"] in only]
    leave = set(filter(None, a.without.split(",")))
    if leave - {p["id"] for p in P}: sys.exit(f"no such photos: {sorted(leave - {p['id'] for p in P})}")
    P = [p for p in P if p["id"] not in leave]; P = P[:a.first] if a.first else P; refuse_test_photos(P, W); os.makedirs(W + a.name, exist_ok=True); out = []
    if a.shine: os.makedirs(f"{W}{a.name}-shine", exist_ok=True)
    with ProcessPoolExecutor(a.workers) as pool:
        for got, say in pool.map(make, [(W, i, p, a) for i, p in enumerate(P)]): out += got; [print(x, flush=True) for x in say]
    json.dump(out, open(f"{W}{a.name}.json", "w", encoding="utf8"), indent=1)
    if a.shine: json.dump([dict(p, file=p["file"].replace(a.name + "/", a.name + "-shine/", 1)) for p in out], open(f"{W}{a.name}-shine.json", "w", encoding="utf8"), indent=1)
    print(a.name, len(out), "photos of", len({p["board"] for p in out}), "boards,", {w: sum(p["ring"] == w for p in out) for w in {p["ring"] for p in out}})


if __name__ == "__main__":
    main()
