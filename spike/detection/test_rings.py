"""Checks of real_boards/rings.py, on a drawn board. usage: python test_rings.py   (needs the typefaces of Windows)"""
import hashlib, json, math, os, sys, tempfile
from types import SimpleNamespace
import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "real_boards")]
import rings, scenes
from board import apply_h, homography
from scenes import MM

TO = np.array([[1.8, 0.1, 520], [0.0, 1.9, 480], [0.0001, 0, 1.0]])


def drawn():
    """A board with a grey wall, seen a little from the side, and its entry in backs.json."""
    im = np.full((980, 1050, 3), 120, np.uint8)
    ring = lambda r, t: np.int32(apply_h(TO, [[r * math.sin(x), -r * math.cos(x)] for x in t]))
    cv2.fillPoly(im, [ring(226, np.linspace(0, 2 * math.pi, 200))], (30, 30, 30))
    for k in range(20):
        a = np.radians(np.linspace(18 * k - 9, 18 * k + 9, 12))
        cv2.fillPoly(im, [np.vstack([ring(0, [0]), ring(170, a)])], (150, 190, 205) if k % 2 else (30, 30, 30))
    im = np.clip(im + np.random.default_rng(0).normal(0, 2, im.shape), 0, 255).astype(np.uint8)
    cal = apply_h(TO, MM)
    return im, dict(id="b", board="b", file="b.png", pictures=3, cal=cal.tolist(), im=cal.tolist(), mm=MM.tolist(), centre=[525, 490], long=1050, lamp=dict(kind="lamp", angle=0, aside=500, height=700, size=60, ambient=0.3))


def radius(im):
    h, w = im.shape[:2]
    mm = apply_h(np.linalg.inv(TO), np.stack(np.meshgrid(np.arange(w), np.arange(h)), -1).reshape(-1, 2).astype(float))
    return np.hypot(mm[:, 0], mm[:, 1]).reshape(h, w)


def test_a_ring_is_fixed_by_its_seed():
    (one, a, _), (same, b, _), (other, _, _) = rings.flat_ring((1, 2, 3)), rings.flat_ring((1, 2, 3)), rings.flat_ring((1, 2, 4))
    assert a == b and np.array_equal(one, same) and not np.array_equal(one, other)
    assert {rings.flat_ring((5, i), kinds=("tabs",))[1] for i in range(4)} == {"tabs"}
    assert one[..., 3].max() == 1 and one[one[..., 3] == 0].max() == 0


def test_only_the_ring_changes():
    im, p = drawn()
    ring, _, _ = rings.flat_ring((3, 0), black=rings.black_of(im, p))
    new, r = rings.lay(im, p, ring, 7), radius(im)
    rest = (r < rings.INNER - 2) | (r > rings.OUTER + 2.5)
    assert np.array_equal(new[rest], im[rest]), "the playing field and the wall stay as they are, to the last bit"
    assert np.abs(new.astype(int) - im)[(r > 180) & (r < 215)].max() > 80, "there are numbers in the ring"
    assert np.array_equal(new, rings.lay(im, p, ring, 7))


def test_wires_that_shine():
    im, p = drawn()
    wires, r = rings.shine((4, 2)), radius(im)
    assert np.array_equal(wires, rings.shine((4, 2))) and wires.min() >= 0 and wires.max() <= 1
    ring, _, _ = rings.flat_ring((3, 0), black=rings.black_of(im, p))
    plain, new = rings.lay(im, p, ring, 7), rings.lay(im, p, ring, 7, wires)
    field = r < rings.INNER - 3
    changed = np.abs(new.astype(int) - plain).max(2) > 0
    assert 0 < changed[field].mean() < 0.03, "a few pieces, and the rest of the field to the last bit"
    assert (new.astype(int) - plain)[field].max() > 50 and (new.astype(int) - plain)[field].min() < -40, "light, and its shadow"
    assert np.array_equal(new[r > rings.OUTER + 2.5], im[r > rings.OUTER + 2.5])


def test_the_same_rings_with_and_without_wires():
    im, p = drawn()
    with tempfile.TemporaryDirectory() as d:
        os.makedirs(d + "/r"), os.makedirs(d + "/r-shine")
        cv2.imwrite(d + "/b.png", im)
        out, say = rings.make((d + "/", 0, p, SimpleNamespace(name="r", rings=2, seed=5, kind="train", kinds="tabs,small", shine=True)))
        assert [x["id"] for x in out] == ["b-0", "b-1"] and not say and all(x["clear"] >= rings.CLEAR for x in out)
        r = radius(im)
        for x in out:
            plain, shine = cv2.imread(f"{d}/{x['file']}"), cv2.imread(f"{d}/{x['file'].replace('r/', 'r-shine/')}")
            differs = np.abs(plain.astype(int) - shine).max(2) > 0
            assert differs[r < rings.INNER].any() and not differs[r > rings.INNER + 3].any(), "the same ring"


def test_a_twin_has_the_same_darts():
    import make
    im, p = drawn()
    other = np.clip(im.astype(int) + 25, 0, 255).astype(np.uint8)
    before = scenes.W
    with tempfile.TemporaryDirectory() as d:
        scenes.W = d + "/"
        scenes.photo.cache_clear(), scenes.camera.cache_clear()
        cv2.imwrite(d + "/b.png", im), cv2.imwrite(d + "/c.png", other)
        s = next(s for s in (scenes.scene("t", i, p, 1, "train") for i in range(50)) if len(s["darts"]) == 3)
        for x in ("work", "one", "two"): os.makedirs(f"{d}/{x}")
        s = make.prepare((s, p, d + "/work/", dict(p, file="c.png")))
        # Blender's part: a red square for a dart.
        dart = np.zeros((800, 800, 4), np.float32)
        dart[300:340, 380:420] = 0.6, 0.02, 0.02, 1
        np.savez(f"{d}/work/{s['name']}.npz", dart=dart, shade=np.ones((800, 800), np.float32), level=np.full((800, 800), 0.5, np.float32))
        assert make.finish((s, d + "/work/", d + "/one/", d + "/two/")) is None
        one, two = (cv2.imread(f"{d}/{x}/{s['name']}.jpg").astype(int) for x in ("one", "two"))
        for got in (one, two): assert (got[305:335, 385:415, 2] - got[305:335, 385:415, 0]).mean() > 60, "the dart is in both"
        assert 15 < (two - one)[420:480, 200:260].mean() < 35, "each in its own photo"
        scenes.W = before
        scenes.photo.cache_clear()
    many = [dict(name="x", seed=i, darts=[] if i % 2 else [1]) for i in range(400)]
    kept = [s for s in many if s["darts"] or np.random.default_rng((s["seed"], 3)).random() < 0.4]
    assert 60 < sum(not s["darts"] for s in kept) < 100


def test_the_share_of_empty_pictures():
    _, p = drawn()
    scenes.camera.cache_clear()
    n = [sum(not scenes.scene("t", i, p, 1, "train", *e)["darts"] for i in range(200)) for e in ((), (0.15,), (0.4,))]
    assert n[0] == n[1] < 50 < 60 < n[2] < 100, n


def test_the_ring_lies_where_the_numbers_belong():
    im, p = drawn()
    marked = np.zeros((4 * rings.HALF, 4 * rings.HALF, 4), np.float32)
    yy, xx = (np.mgrid[0:4 * rings.HALF, 0:4 * rings.HALF] - 2 * rings.HALF) / 2
    marked[..., 3] = (np.hypot(xx, yy) > rings.INNER) & (np.hypot(xx, yy) < rings.OUTER)
    marked[np.hypot(xx - 200 * math.sin(math.radians(54)), yy + 200 * math.cos(math.radians(54))) < 8, :3] = 1  # at the 4
    new = rings.lay(im, p, marked, 1)
    r = radius(im)
    bright = np.where((r > 175) & (r < 220), new.max(2), 0)
    y, x = np.unravel_index(cv2.GaussianBlur(bright, (0, 0), 5).argmax(), bright.shape)
    assert np.hypot(*(apply_h(TO, [[200 * math.sin(math.radians(54)), -200 * math.cos(math.radians(54))]])[0] - [x, y])) < 5


def test_how_much_the_numbers_stand_out():
    im, p = drawn()
    _, _, numbers = rings.flat_ring((3, 0))
    flat = np.zeros((4 * rings.HALF, 4 * rings.HALF, 4), np.float32)
    flat[..., 3] = 1
    found = []
    for ink in (0.02, 0.1, 0.8):
        flat[..., :3] = 0.02 + (ink - 0.02) * numbers[..., None]
        found.append(rings.clear(rings.lay(im, p, flat, 1), p, numbers))
    assert found[0] < 6 < found[1] < found[2] and found[2] > 90, found


def test_the_black_is_that_of_the_photo():
    im, p = drawn()
    black = rings.black_of(im, p)
    flat = np.zeros((4 * rings.HALF, 4 * rings.HALF, 4), np.float32)
    flat[..., :3], flat[..., 3] = (black / 255) ** 2.2, 1
    new, r = rings.lay(im, p, flat, 1), radius(im)
    assert abs(new[(r > 185) & (r < 215)].mean() - 30) < 7


def test_photos_for_testing_get_no_ring_and_no_darts():
    im, p = drawn()
    with tempfile.TemporaryDirectory() as d:
        cv2.imwrite(d + "/b.png", im)
        scenes.refuse_test_photos([p], d + "/")
        sha = hashlib.sha256(open(d + "/b.png", "rb").read()).hexdigest()
        json.dump([dict(name="b", sha256=sha)], open(d + "/test-only.json", "w"))
        try: scenes.refuse_test_photos([p], d + "/")
        except SystemExit as e: assert "only for testing: b" in str(e)
        else: raise AssertionError("it has to stop")


if __name__ == "__main__":
    tests = [(k, f) for k, f in list(globals().items()) if k.startswith("test_")]
    for k, f in tests:
        f()
        print("ok", k)
    print(len(tests), "tests pass")
