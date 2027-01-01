"""Made-up boards and scenes for the dart detector. usage: gen.py <train|check> <boards> <pictures> <seed> [--name folder] [--worn] [--side] [--grey] [--rings mixed|blank]

Writes board and wall textures and one scene per picture; render.py (Blender) makes the pictures. Names and logos are
made up. The check set has its own names, fonts, flight shapes and colours, so it isn't what the model trained on.
--worn: more worn, cracked and empty boards, more views from the side, and flights that hide their own tip.
--side: a phone about 30 to 50 degrees to the left or right of the board and a lamp from the side, so long shadows; often dark
darts with a gold point on dark segments, and darts close together. 1 in 8 of the pictures with darts is dark and noisy.
--grey: boards that lay outside for years: grey instead of black, also around the double ring, pale rings that are gone in
places, and grass, leaves or gravel around them. For choosing a round.
--rings mixed: other number rings: small numbers on tabs or at the edge with large letters beside them, printed, level or
coloured numbers. --rings blank: numbers that can't be read, or none at all. Without it the boards are the same as before.
"""
import argparse, json, math, os, sys
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

OUT = os.environ.get("KNURL_MADE_UP", os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../../knurl-work/synth")).replace("\\", "/") + "/"
ap = argparse.ArgumentParser()
ap.add_argument("kind", choices=["train", "check"]); ap.add_argument("boards", type=int); ap.add_argument("pictures", type=int); ap.add_argument("seed", type=int)
ap.add_argument("--name"); ap.add_argument("--worn", action="store_true"); ap.add_argument("--side", action="store_true"); ap.add_argument("--grey", action="store_true"); ap.add_argument("--rings", choices=["mixed", "blank"])
args = ap.parse_args()
kind, n_boards, n_pics, seed, WORN = args.kind, args.boards, args.pictures, args.seed, args.worn
NAME = args.name or kind
rng = np.random.default_rng(seed)
K, HALF = 4.0, 350  # pixels per mm, half the side in mm
S = int(2 * HALF * K)
C = S / 2
F = "C:/Windows/Fonts/"
FONTS = {"train": ["arialbd", "impact", "bahnschrift", "verdanab", "tahomabd", "calibrib", "segoeuib", "georgiab", "consolab", "trebucbd", "ariblk"],
         "check": ["cambriab", "candarab", "corbelb", "constanb", "framd", "comicbd", "timesbd", "courbd"]}[kind]
FONTS = [f for f in (F + x + ".ttf" for x in FONTS) if os.path.exists(f)]
WORDS = {"train": "NORDAX VELTRIX PUBLINE ARROWEL MASTRON TRIPLEX KESTREL BRISTOL-X OAKHILL TUNGSTAR PROLINE-7 DRAVEN SIXWAY LEAGUE CORETEC HALDEN FLYTE GRANDE ONYX TOURNEY MERIDIAN PRIMO SISAL PRO COMPETITION EDITION STEEL BULLSON REDLINE".split(),
         "check": "WOLVEN ASTORIA QUIVER HARBOUR ZENTRA PICKWICK FALCO MARLOW TENOR ROYSTON GUILD VANTA".split()}[kind]
SMALL = {"train": ["GEN", "PRO", "TEC", "MK2", "X9", "EVO", "UK", "NL", "TM", "LVL", "S7", "DUO", "MAX", "ONE"], "check": ["ZR", "HQ", "V4", "TOP", "ACE", "K1"]}[kind]
NUM = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5]
yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
dx, dy = (xx - C) / K, (yy - C) / K
RAD = np.hypot(dx, dy)
ANG = np.degrees(np.arctan2(dx, -dy)) % 360
SEC = (((ANG + 9) % 360) // 18).astype(int)
pick = lambda v, p=None: v[int(rng.choice(len(v), p=p))]
U = lambda a, b: float(rng.uniform(a, b))


def noise(cell, amp):
    """Soft noise with spots of about `cell` mm."""
    n = max(4, int(2 * HALF / cell))
    return cv2.resize(rng.normal(0, amp, (n, n)).astype(np.float32), (S, S), interpolation=cv2.INTER_CUBIC)


def colour(base, spread):
    return np.clip(np.array(base, np.float32) + rng.normal(0, spread, 3), 0, 255)


def stamp(img, text, r_mm, deg, height_mm, col, arc=False, flip=False, spacing=1.0, bg=None, level=False, narrow=1.0):
    """Text at a place on the board; along the circle when `arc`. `flip`: readable at the bottom. `level`: upright everywhere."""
    font = ImageFont.truetype(pick(FONTS) if stamp.font is None else stamp.font, max(8, int(height_mm * K)))
    parts = list(text) if arc else [text]
    widths = [font.getlength(p) / K * spacing for p in parts]
    at = -sum(widths) / 2
    for p, w in zip(parts, widths):
        a = deg + (math.degrees((at + w / 2) / r_mm) * (-1 if flip else 1) if arc else 0)
        at += w
        box = font.getbbox(p)
        W, H = int(box[2] - box[0] + 12), int(box[3] - box[1] + 12)
        tile = Image.new("RGBA", (W, H), (0, 0, 0, 0) if bg is None else (*map(int, bg), 255))
        ImageDraw.Draw(tile).text((6 - box[0], 6 - box[1]), p, font=font, fill=(*map(int, col), 255))
        if narrow != 1: tile = tile.resize((max(1, int(W * narrow)), H), Image.LANCZOS)
        if not level: tile = tile.rotate(-(a + (180 if flip else 0)), expand=True, resample=Image.BICUBIC)
        x, y = C + r_mm * K * math.sin(math.radians(a)), C - r_mm * K * math.cos(math.radians(a))
        img.alpha_composite(tile, (int(np.clip(x - tile.width / 2, 0, S - tile.width)), int(np.clip(y - tile.height / 2, 0, S - tile.height))))
stamp.font = None


def logo(img, r_mm, deg, size):
    """A small emblem: a pill of two or three colours with letters, a badge, a star, a clip or a few letters."""
    W, H = int(size * K * 2.6), int(size * K)
    t = Image.new("RGBA", (W, H), (0, 0, 0, 0)); d = ImageDraw.Draw(t)
    cols = [tuple(int(v) for v in colour(pick([(205, 30, 40), (235, 225, 200), (20, 20, 20), (230, 230, 230), (30, 90, 180), (220, 170, 40), (30, 140, 70)]), 12)) for _ in range(4)]
    what = pick(["pill", "badge", "star", "clip", "letters", "ring"], [.34, .18, .08, .16, .14, .10])
    font = ImageFont.truetype(pick(FONTS), max(7, int(H * .6)))
    if what == "pill":
        k = int(rng.integers(2, 4))
        d.rounded_rectangle((0, 0, W - 1, H - 1), H // 2, fill=(*cols[0], 255), outline=(*cols[3], 255), width=max(1, H // 12))
        d.rectangle((W // k, H // 12, 2 * W // k if k == 3 else W - H // 2, H - H // 12), fill=(*cols[1], 255))
        for i in range(k):
            s = pick(SMALL); d.text((W * (i + .5) / k, H / 2), s, font=font, fill=(*cols[2 if i == 1 else 3], 255), anchor="mm")
    elif what == "badge":
        d.ellipse((W // 2 - H // 2, 0, W // 2 + H // 2, H - 1), fill=(*cols[0], 255), outline=(*cols[1], 255), width=max(1, H // 10)); d.text((W / 2, H / 2), pick(SMALL)[:2], font=font, fill=(*cols[1], 255), anchor="mm")
    elif what == "star":
        p = [(W / 2 + (H / 2 if i % 2 else H / 5) * math.sin(i * math.pi / 5), H / 2 - (H / 2 if i % 2 else H / 5) * math.cos(i * math.pi / 5)) for i in range(10)]; d.polygon(p, fill=(*cols[0], 255))
    elif what == "clip":
        g = int(U(40, 130)); d.rounded_rectangle((W * .3, 0, W * .7, H - 1), H // 5, fill=(g, g, g, 255), outline=(g // 2,) * 3 + (255,), width=2); d.ellipse((W * .5 - H * .12, H * .38, W * .5 + H * .12, H * .62), fill=(225, 225, 225, 255))
    elif what == "ring":
        d.ellipse((W // 2 - H // 2, 0, W // 2 + H // 2, H - 1), outline=(*cols[1], 255), width=max(2, H // 8))
    else:
        d.text((W / 2, H / 2), pick(SMALL) + pick(["", "-" + pick(SMALL), " " + pick(SMALL)]), font=font, fill=(*cols[1], 255), anchor="mm")
    t = t.rotate(-(deg + pick([0, 180, 90, -90, U(-60, 60)])), expand=True, resample=Image.BICUBIC)
    x, y = C + r_mm * K * math.sin(math.radians(deg)), C - r_mm * K * math.cos(math.radians(deg))
    img.alpha_composite(t, (int(np.clip(x - t.width / 2, 0, S - t.width)), int(np.clip(y - t.height / 2, 0, S - t.height))))


def usual_ring(pil):
    """Numbers of 13 to 20 mm: a wire ring or flat print."""
    stamp.font = pick(FONTS + [F + "segoeuil.ttf", F + "calibril.ttf", F + "bahnschrift.ttf", F + "segoeuisl.ttf"] * 5)
    nc, r0, h = colour(pick([(235, 235, 232), (200, 200, 204), (228, 200, 150)], [.7, .2, .1]), 5), U(200, 209), U(18, 27)
    upright = rng.random() < .5
    shade = Image.new("RGBA", pil.size, (0, 0, 0, 0)); face = Image.new("RGBA", pil.size, (0, 0, 0, 0))
    for k, n in enumerate(NUM):
        flip = upright and 90 < k * 18 < 270
        stamp(face, str(n), r0, k * 18 + U(-.6, .6), h, nc, flip=flip)
    sh = np.array(face)[..., 3]; o = int(U(3, 9)); sh = np.roll(sh, (o, int(U(-9, 9))), (0, 1)); black = np.zeros((*sh.shape, 4), np.uint8); black[..., 3] = (sh * .6).astype(np.uint8)
    pil.alpha_composite(Image.fromarray(black)); pil.alpha_composite(face)


def other_ring(pil, rim, narrow=False):
    """Numbers as on boards whose ring isn't the usual one, with what stands beside them. Gives the kind and the numbers.
    `narrow`: numbers that are higher than wide, on tabs over the coloured marks, and more often ten words and marks in turn."""
    what = pick(["tabs", "small", "printed", "usual"], [.42, .25, .2, .13]); face = Image.new("RGBA", pil.size, (0, 0, 0, 0)); under = ImageDraw.Draw(pil)
    h, r = {"tabs": (U(8.5, 13), U(209, 216)), "small": (U(8.5, 16), U(196, 216)), "printed": (U(16, 28), U(184, 200)), "usual": (U(18, 27), U(200, 209))}[what]
    thin = U(.5, .95) if narrow else 1.0
    if narrow and what in ("tabs", "small"): h, r = U(11, 19), U(208, 214) if what == "tabs" else U(196, 214)
    level = rng.random() < {"tabs": .75, "small": .4, "printed": .5, "usual": .3}[what]; upright = rng.random() < .5
    ink = colour(pick([(238, 238, 236), (190, 190, 194), (228, 206, 160), (206, 40, 44), (226, 180, 50), (70, 130, 205)], [.6, .14, .08, .08, .06, .04]), 5)
    if what in ("tabs", "small") and rng.random() < .88:
        # Large letters and coloured marks nearer to the board than the numbers, where they are easily taken for numbers.
        n, turn, word, size, at = int(pick([3, 4, 5, 6, 8])), U(0, 60), pick(WORDS), U(11, 22), U(182, 195); marks = rng.random() < .6; paint = colour(pick([(206, 52, 32), (190, 28, 38), (40, 90, 170), (214, 172, 60), (120, 120, 124)]), 8); letters = colour(pick([(150, 150, 152), (232, 232, 230), (228, 206, 160)], [.5, .35, .15]), 8); wide = U(9, 15); round_ = rng.random() < .6
        if narrow: n = int(pick([4, 6, 8, 10], [.15, .15, .2, .5])); turn = U(0, 60) if rng.random() < .5 else 18 * int(rng.integers(4)); marks = rng.random() < .75; at_mark = U(188, 203)
        for i in range(n):
            a = turn + 360 * i / n; flip = not round_ and 90 < a % 360 < 270; mark = marks and i % 2 == 1; stamp.font = pick(FONTS) if i == 0 else stamp.font
            if mark:
                at_ = at_mark if narrow else at; edge = [(at_ + s, a + t) for s, ts in ((size * .62, np.linspace(-wide, wide, 12)), (-size * .62, np.linspace(wide, -wide, 12))) for t in ts]
                under.polygon([(C + q * K * math.sin(math.radians(t)), C - q * K * math.cos(math.radians(t))) for q, t in edge], fill=(*map(int, paint), 255))
            stamp(pil, pick(SMALL) if mark else word, at_mark - size * .2 if narrow and mark else at, a, size * (.75 if mark else 1), rim * .8 if mark else letters, arc=True, flip=flip, spacing=U(1, 1.25))
    stamp.font = pick(FONTS + [F + "segoeuib.ttf", F + "bahnschrift.ttf", F + "calibrib.ttf"] * 3)
    tab = np.clip(rim + U(8, 40), 0, 255) if rng.random() < .8 else colour((205, 205, 205), 10)
    if what == "tabs":
        if tab.mean() > 150: ink = colour((26, 26, 28), 5)
        for k in range(20):
            W, H = int(h * K * (1.75 if not narrow else .75 + 1.1 * thin)), int(h * K * (1.5 if not narrow else 1.15)); t = Image.new("RGBA", (W, H), (0, 0, 0, 0)); ImageDraw.Draw(t).rounded_rectangle((0, 0, W - 1, H - 1), H // 3, fill=(*map(int, tab), 255), outline=(*map(int, tab * .6), 255), width=2)
            t = t.rotate(-18 * k, expand=True, resample=Image.BICUBIC); a = math.radians(18 * k); pil.alpha_composite(t, (int(C + r * K * math.sin(a) - t.width / 2), int(C - r * K * math.cos(a) - t.height / 2)))
        under.ellipse((C - 222 * K, C - 222 * K, C + 222 * K, C + 222 * K), outline=(*map(int, tab), 255), width=int(U(2, 6) * K))
    for k, n in enumerate(NUM): stamp(face, str(n), r, k * 18 + U(-.6, .6), h, ink, flip=not level and upright and 90 < k * 18 < 270, level=level, narrow=thin)
    if args.rings == "blank":
        dim = np.array(face); dim[..., 3] = (dim[..., 3] * (0 if rng.random() < .5 else U(.03, .18))).astype(np.uint8); face = Image.fromarray(dim); what += ", blank"
    return what, face


def cracks(im, light_only):
    """Wide dark cracks, often with side branches, as in a board that has dried out."""
    mark, width = np.zeros((S, S), np.uint8), U(1, 4) * K
    for _ in range(int(rng.integers(3, 45))):
        r, a = 160 * math.sqrt(rng.random()), U(0, 6.28); start = np.array([C + r * K * math.cos(a), C + r * K * math.sin(a)]); way = U(0, 6.28)
        for b in range(int(pick([1, 2, 3], [.4, .25, .35]))):
            p, t, n = start, way + b * 2.1 + rng.normal(0, .35), int(U(5, 30))
            for k in range(n):
                t += rng.normal(0, .22); q = p + 2 * K * np.array([math.cos(t), math.sin(t)])
                cv2.line(mark, tuple(int(v) for v in p), tuple(int(v) for v in q), 255, max(2, int(width * (1 - .75 * k / n) * U(.75, 1.1))), cv2.LINE_AA); p = q
    mark = cv2.GaussianBlur(mark, (0, 0), U(.6, 2.5)).astype(np.float32) / 255 * U(.7, 1)
    mark[RAD > 168] = 0
    if light_only: mark[(SEC % 2 == 0) | (RAD < 16)] = 0
    return im * (1 - mark[..., None]) + U(6, 40) * mark[..., None]


def dry(im):
    """Faded and yellowed, with loose fibres."""
    im = im * (1 - np.array((0, U(.02, .14), U(.08, .4)), np.float32)); grey = im.mean(-1, keepdims=True); k = U(.05, .4); im = im * (1 - k) + (grey * .6 + 45) * k
    fibres = np.zeros((S, S), np.uint8)
    for _ in range(int(rng.integers(150, 1400))):
        r, a, t, n = 168 * math.sqrt(rng.random()), U(0, 6.28), U(0, 6.28), U(2, 9) * K; x, y = C + r * K * math.cos(a), C + r * K * math.sin(a)
        cv2.line(fibres, (int(x), int(y)), (int(x + n * math.cos(t)), int(y + n * math.sin(t))), int(U(60, 255)), int(U(1, 3)), cv2.LINE_AA)
    m = fibres.astype(np.float32)[..., None] / 255 * U(.2, .7)
    return im * (1 - m) + np.array((176, 158, 126), np.float32) * m


def bleached(im, band):
    """The dark segments turn grey, the light ones lose their colour, and the rings fade, most on one side of the board."""
    odd = (SEC % 2 == 1) & (RAD > 16); field = RAD <= 170; soft = lambda cell: np.clip(noise(cell, .35) + .5, 0, 1)
    k = (U(.45, .85) + .25 * (soft(40) - .5) + .15 * (soft(4) - .5))[..., None]; grey = colour(pick([(122, 122, 116), (108, 110, 108), (134, 128, 116)]), 7)
    im = np.where((field & ~odd & ~band)[..., None], im * (1 - k) + grey * k, im)
    k = (U(.1, .45) * soft(50))[..., None]; im = np.where((field & odd & ~band)[..., None], im * (1 - k) + np.array((188, 178, 150), np.float32) * k, im)
    a = U(0, 6.28); way = np.clip((dx * math.cos(a) + dy * math.sin(a)) / 170 * .5 + .5, 0, 1); k = np.clip(U(.1, .4) + U(.2, .65) * way * (.6 + .8 * soft(12)), 0, .92)[..., None]
    im = np.where(band[..., None], im * (1 - k) + np.array((176, 166, 146), np.float32) * k, im)
    k = np.clip(U(.45, .95) + .3 * (soft(30) - .5), 0, 1)[..., None]; pale = colour(pick([(158, 156, 146), (176, 168, 148), (138, 140, 136)]), 8)
    return np.where(((RAD > 170) & (RAD < U(196, 212)))[..., None], im * (1 - k) + pale * k, im)


def board(i):
    stamp.font = None
    dark = colour(pick([(22, 21, 22), (34, 32, 31), (48, 45, 42), (26, 26, 34)]), 4)
    light = colour(pick([(226, 200, 160), (214, 192, 158), (236, 226, 204), (198, 168, 122), (240, 238, 230), (208, 200, 186)]), 8)
    red, green = colour(pick([(196, 28, 40), (170, 30, 34), (214, 48, 44), (150, 36, 38)]), 10), colour(pick([(18, 132, 74), (22, 104, 62), (30, 150, 96), (40, 92, 60)]), 10)
    if rng.random() < .05: green = colour((40, 80, 170), 15)
    if rng.random() < .03: red = colour((60, 60, 160), 15)
    odd = SEC % 2 == 1
    ring = U(8, 10)
    im = np.where(odd[..., None], light, dark).astype(np.float32)
    band = ((RAD > 107.4 - ring) & (RAD <= 107.4)) | ((RAD > 170 - ring) & (RAD <= 170))
    im[band] = np.where(odd[..., None], green, red)[band]
    im[RAD <= 15.9] = green; im[RAD <= 6.35] = red
    rim = RAD > 170
    im[rim] = dark if rng.random() < .85 else colour(pick([(120, 20, 26), (24, 40, 90), (70, 70, 72), (20, 70, 45)]), 10)
    # Wear, fibres and holes.
    old = U(0, 1) ** 1.6
    worn = WORN and rng.random() < .4
    if worn: old = U(.55, 1)
    grain = noise(1.2, 5 + 9 * old) + noise(9, 3 + 8 * old) + noise(60, 3 + 9 * old)
    im += grain[..., None] * (.28 + .72 * (im.mean(-1, keepdims=True) / 160))
    if old > .35:
        fade = np.clip(noise(45, .5), 0, 1)[..., None] * .5 * old; im = im * (1 - fade * .5) + np.array((150, 138, 122)) * fade * .5
    for _ in range(int(60 + 1500 * old)):
        r, a = 165 * math.sqrt(rng.random()), U(0, 360)
        if rng.random() < .4: r, a = 103 + rng.normal(0, 12), pick([0, 0, 0, 198, 162]) + rng.normal(0, 8)
        x, y = C + r * K * math.sin(math.radians(a)), C - r * K * math.cos(math.radians(a))
        g = U(15, 70) if rng.random() < .8 else U(150, 210)
        cv2.circle(im, (int(x), int(y)), int(U(1, 3.4)), (g, g * .93, g * .85), -1)
    for _ in range(int(rng.integers(0, 50) * old)):  # cracks
        p = np.array([C, C]) + 150 * K * math.sqrt(rng.random()) * np.array([math.cos(t := U(0, 6.28)), math.sin(t)]); a = U(0, 6.28); pts = [p]
        for _ in range(int(rng.integers(4, 16))): a += rng.normal(0, .5); pts.append(pts[-1] + 9 * np.array([math.cos(a), math.sin(a)]))
        cv2.polylines(im, [np.int32(pts)], False, tuple(float(v) for v in dark * .8 + 50), 1, cv2.LINE_AA)
    if worn: im = dry(im)
    if WORN and rng.random() < 1 / 3: im = cracks(im, rng.random() < .5)
    if args.grey: im = bleached(im, band)
    # Surround.
    surround = 0 if rng.random() < .38 else U(300, 345)
    if args.grey: surround = 0
    if surround:
        sc = colour(pick([(20, 20, 21), (24, 24, 26), (160, 24, 32), (26, 46, 120), (30, 90, 60), (90, 90, 94), (140, 96, 58), (225, 225, 222)], [.36, .18, .12, .1, .06, .07, .06, .05]), 8)
        m = RAD > 226; im[m] = sc + (noise(2, 3) + noise(80, 5))[m][:, None]
    pil = Image.fromarray(np.clip(im, 0, 255).astype(np.uint8)).convert("RGBA")
    ink = lambda: colour(pick([(232, 214, 170), (238, 238, 238), (208, 34, 40), (214, 172, 60), (190, 190, 194), (60, 120, 200)], [.26, .32, .16, .12, .08, .06]), 6)
    if rng.random() < .82: stamp.font = pick(FONTS); stamp(pil, pick(WORDS), U(181, 192), pick([0, 0, 0, U(-20, 20)]), U(9, 20), ink(), arc=True)
    if rng.random() < .7:
        stamp.font = pick(FONTS); stamp(pil, pick(WORDS) + pick(["", " 5", " 6", "-X"]), U(181, 192), 180 + pick([0, 0, U(-20, 20)]), U(8, 17), ink(), arc=True, flip=True)
    if rng.random() < .35: stamp(pil, pick(WORDS) + " " + pick(WORDS), U(176, 180) + 18, 180, U(3, 5), ink(), arc=True, flip=True)
    for _ in range(int(pick([0, 0, 1, 2, 3, 4, 5, 7]))): logo(pil, U(178, 200), U(0, 360), U(5, 13))
    if rng.random() < .4:  # the same mark on both sides, as many boards have
        size, r = U(6, 12), U(180, 194)
        for a in (pick([120, 126, 110]), pick([240, 234, 250])): logo(pil, r, a, size)
    if surround:
        stamp.font = pick(FONTS)
        mid = (226 + surround) / 2
        for a in pick([[0, 180], [0], [0, 90, 180, 270], [45, 135, 225, 315], []]): stamp(pil, pick(WORDS), mid + U(-12, 12), a, U(18, 46), ink(), arc=True, flip=90 < a < 270)
        for _ in range(int(rng.integers(0, 7))): logo(pil, mid + U(-20, 20), U(0, 360), U(12, 34))
        d = ImageDraw.Draw(pil)
        for _ in range(int(rng.integers(0, 4))):
            r, a, w = mid + U(-30, 30), U(0, 360), U(15, 60); c = tuple(int(v) for v in ink())
            for o in (0, U(4, 9)): d.arc((C - (r + o) * K, C - (r + o) * K, C + (r + o) * K, C + (r + o) * K), a, a + w, fill=c, width=int(U(5, 12)))
    ring_kind = None
    if args.rings:
        ring_kind, face = other_ring(pil, np.array(dark))
        pil.alpha_composite(face)
    else: usual_ring(pil)
    im = np.array(pil.convert("RGB")).astype(np.float32)
    # Wires, with their own thin shadow.
    w, wc, mark = pick([U(.35, .8), U(.8, 1.4)], [.7, .3]), float(U(80, 205)), np.zeros((S, S), np.uint8)
    line = max(1, int(round(w * K)))
    end = pick([170, 172, 178, 184])
    for k in range(20):
        a = math.radians(k * 18 + 9)
        cv2.line(mark, (int(C + 15.9 * K * math.sin(a)), int(C - 15.9 * K * math.cos(a))), (int(C + end * K * math.sin(a)), int(C - end * K * math.cos(a))), 255, line, cv2.LINE_AA)
    for r in (6.35, 15.9, 107.4 - ring, 107.4, 170 - ring, 170): cv2.circle(mark, (int(C), int(C)), int(r * K), 255, line, cv2.LINE_AA)
    if rng.random() < .6: cv2.circle(mark, (int(C), int(C)), int(U(214, 220) * K), 255, max(3, int(U(1, 2.4) * K)), cv2.LINE_AA)
    s = np.roll(mark, (int(U(2, 6)), int(U(-6, 6))), (0, 1)).astype(np.float32)[..., None] / 255 * U(.2, .6)
    im = im * (1 - s) + 12 * s
    m = mark.astype(np.float32)[..., None] / 255; im = im * (1 - m) + (wc + noise(3, 12)[..., None]) * m
    cv2.imwrite(f"{OUT}{NAME}/board{i:04d}.jpg", np.clip(im, 0, 255).astype(np.uint8)[..., ::-1], [cv2.IMWRITE_JPEG_QUALITY, 92])
    out = {"surround": surround, "rim": [float(v) / 255 for v in dark], "gloss": U(.35, .95)}
    return {**out, "ring": ring_kind} if ring_kind else out


def ground(i):
    """What a board outside lies on: thousands of blades, leaves or stones in a few colours, light and dark right beside each other."""
    n = 1000; what = pick(["grass", "leaves", "gravel"], [.5, .25, .25]); tint = {"grass": [(96, 116, 48), (150, 132, 78), (62, 78, 34), (176, 158, 104)], "leaves": [(150, 92, 44), (110, 70, 36), (178, 132, 66), (74, 60, 36)], "gravel": [(150, 146, 138), (108, 106, 102), (186, 180, 168), (84, 82, 80)]}[what]
    im = np.ones((n, n, 3), np.uint8) * np.array((34, 32, 24), np.uint8); count = {"grass": 26000, "leaves": 5200, "gravel": 9000}[what]
    for _ in range(count):
        x, y, a = int(U(0, n)), int(U(0, n)), U(0, 6.28); c = tuple(float(v) for v in np.clip(colour(pick(tint), 12) * U(.35, 1.35), 0, 255))
        if what == "grass": m = U(8, 34); cv2.line(im, (x, y), (int(x + m * math.cos(a)), int(y + m * math.sin(a))), c, int(U(1, 3)), cv2.LINE_AA)
        else: r = U(5, 13) if what == "leaves" else U(3, 9); cv2.ellipse(im, (x, y), (int(r), int(r * U(.4, .9))), math.degrees(a), 0, 360, c, -1, cv2.LINE_AA)
    cv2.imwrite(f"{OUT}{NAME}/wall{i:03d}.jpg", im[..., ::-1], [cv2.IMWRITE_JPEG_QUALITY, 90])


def wall(i):
    n = 1000; what = pick(["paint", "wood", "brick", "tiles", "foam"], [.55, .18, .12, .08, .07])
    base = colour(pick([(235, 232, 224), (190, 196, 184), (120, 130, 140), (88, 60, 44), (60, 62, 68), (200, 180, 150), (150, 60, 50), (40, 60, 90), (214, 214, 218)]), 10)
    g = lambda c, a: cv2.resize(rng.normal(0, a, (n // c, n // c)).astype(np.float32), (n, n), interpolation=cv2.INTER_CUBIC)
    im = np.ones((n, n, 3), np.float32) * base + (g(3, 3) + g(60, 4))[..., None]
    if what == "wood":
        im = np.ones((n, n, 3), np.float32) * colour((142, 98, 60), 22); grain = cv2.resize(rng.normal(0, 14, (n, 14)).astype(np.float32), (n, n), interpolation=cv2.INTER_CUBIC); im += (grain.T if rng.random() < .5 else grain)[..., None]
        for k in range(0, n, int(U(110, 220))): im[k:k + 4] *= .45
    elif what in ("brick", "tiles"):
        h, w = (62, 180) if what == "brick" else (150, 150)
        for r, y in enumerate(range(0, n, h)):
            for x in range(-w, n, w):
                x0 = x + (w // 2 if r % 2 and what == "brick" else 0); im[y:y + h - 7, max(0, x0):max(0, x0 + w - 7)] = colour((150, 72, 56) if what == "brick" else base, 9)
        im += g(3, 5)[..., None]
    elif what == "foam":
        im[(yy[:n, :n] // 40 + xx[:n, :n] // 40) % 2 == 0] *= .75
    cv2.imwrite(f"{OUT}{NAME}/wall{i:03d}.jpg", np.clip(im, 0, 255).astype(np.uint8)[..., ::-1], [cv2.IMWRITE_JPEG_QUALITY, 88])


SHAPES = {"train": ["standard", "slim", "kite", "pear"], "check": ["fantail", "heart"]}[kind]


def look_of_darts():
    """One set: three darts of a player look the same, most of the time."""
    hue = [(.02, .1, .75), (.7, .02, .03), (.02, .02, .02), (.9, .9, .9), (.02, .45, .1), (.85, .55, .02), (.4, .05, .6), (.0, .5, .7), (.9, .25, .5), (.3, .3, .32)]
    if kind == "check": hue = [(.95, .35, .02), (.02, .3, .3), (.55, .4, .3), (.75, .8, .1), (.15, .1, .35)]
    metal = pick([((.55, .55, .56), 1), ((.75, .55, .2), 1), ((.03, .03, .03), .6), ((.35, .33, .32), 1), ((.8, .8, .82), 1)], [.4, .16, .2, .14, .1])
    return {"point": U(19, 34), "point_dark": bool(rng.random() < .25), "barrel": U(38, 56), "barrel_r": U(2.9, 4.3), "barrel_col": metal[0], "metal": metal[1], "taper": pick(["straight", "bomb", "torpedo"]), "rings": int(rng.integers(0, 14)),
            "shaft": U(18, 56), "shaft_r": U(1.9, 3.0), "shaft_col": pick(hue), "shaft_metal": float(rng.random() < .25), "shape": pick(SHAPES), "flight_len": U(28, 50), "flight_w": U(13, 24),
            "flight_col": pick(hue), "flight_col2": pick(hue), "pattern": pick(["plain", "halves", "stripe", "edge", "fade"], [.4, .2, .14, .14, .12]), "alpha": pick([1.0, U(.75, .95), U(.25, .7)], [.42, .2, .38]), "rough": U(.15, .7)}


def tips():
    n = int(pick([0, 1, 2, 3], [.30, .15, .20, .35] if WORN else [.12, .22, .26, .40])); out = []
    near, edge = (.45, .20) if WORN else (.30, .11)
    while len(out) < n:
        u = rng.random()
        if out and u < near: p = np.array(out[-1]) + rng.normal(0, pick([5, 12, 25]), 2)
        elif u < near + .15: a, r = math.radians(pick([0, 198, 162, 18, -18]) + rng.normal(0, 7)), 103 + rng.normal(0, 14); p = np.array([r * math.sin(a), r * math.cos(a)])
        elif u < near + .15 + edge: a, r = U(0, 6.28), U(156, 174); p = np.array([r * math.sin(a), r * math.cos(a)])
        elif u < near + .21 + edge: p = rng.normal(0, 12, 2)
        elif u < near + (.27 if WORN else .34) + edge: a, r = U(0, 6.28), pick([U(171, 200), U(200, 224), U(228, 300)], [.55, .3, .15]); p = np.array([r * math.sin(a), r * math.cos(a)])
        else: a, r = U(0, 6.28), 168 * math.sqrt(rng.random()); p = np.array([r * math.sin(a), r * math.cos(a)])
        if all(np.hypot(*(p - q)) > 3.2 for q in out): out.append([float(p[0]), float(p[1])])
    return out


def scene_from_the_side(i, boards, walls):
    """As in a real game: the phone stands beside the player's line and the room has its lamp on one side."""
    b = int(rng.integers(len(boards))); main = look_of_darts(); lean = (U(-14, 14), U(-6, 26)); black = rng.random() < .5
    gold, steel, dark = (.75, .55, .2), (.6, .6, .6), (.05, .05, .05)
    if black: main.update(barrel_col=pick([(.03, .03, .03), (.08, .08, .09), (.12, .11, .1)]), metal=pick([.3, .6, .9]), shaft_col=pick([(.02, .02, .02), (.02, .1, .05), (.02, .04, .15)]), shaft_metal=0., flight_col=pick([(.02, .1, .75), (.01, .12, .06), (.02, .02, .02), (.02, .3, .15)]), pattern="plain", alpha=pick([1.0, U(.3, .8)]))
    main["point_col"] = pick([gold, steel, dark], [.55, .25, .2] if black else [.25, .5, .25])
    n = int(pick([0, 1, 2, 3], [.12, .15, .25, .48])); tight = rng.random() < .55; at = []
    while len(at) < n:
        if at and rng.random() < (.8 if tight else .3): p = np.array(at[-1]) + rng.normal(0, pick([5, 10, 20]), 2)
        else:
            u = rng.random(); a, r = (math.radians(pick([0, 0, 18, -18, 198, 162]) + rng.normal(0, 7)), 103 + rng.normal(0, 26)) if u < .55 else (U(0, 6.28), 168 * math.sqrt(rng.random())) if u < .85 else (U(0, 6.28), U(156, 174)) if u < .93 else (U(0, 6.28), U(172, 222))
            if black and rng.random() < .4 and round(math.degrees(a) / 18) % 2: a += math.radians(18)
            p = np.array([r * math.sin(a), r * math.cos(a)])
        if all(np.hypot(*(p - q)) > 3.2 for q in at): at.append([float(p[0]), float(p[1])])
    darts = []
    for p in at: d = dict(main); d.update(x=p[0], y=p[1], yaw=lean[0] + float(rng.normal(0, 7)), pitch=lean[1] + float(rng.normal(0, 7)), roll=U(0, 90), depth=U(3, 9)); darts.append(d)
    right = rng.random() < .5; side = U(80, 150) if right else U(210, 280); tilt = pick([U(30, 50), U(18, 30), U(50, 60)], [.78, .12, .1]); dist = U(700, 1600)
    # The lamp on the side of the phone or on the other one: then the shadows point at the phone, and all of them are in view.
    way = 1 if right == (rng.random() < .5) else -1; e, r = U(18, 48), U(900, 2600); a = way * U(45, 115)
    lamp = lambda a, e, r, size, power: {"at": [r * math.cos(math.radians(e)) * math.sin(math.radians(a)), r * math.cos(math.radians(e)) * math.cos(math.radians(a)), r * math.sin(math.radians(e))], "size": size, "power": power * (r / 1000) ** 2, "kelvin": U(2600, 5600)}
    lamps = [lamp(a, e, r, U(5, 70), 1)]
    if rng.random() < .3: lamps.append(lamp(U(-180, 180), U(30, 75), U(1200, 2600), U(20, 200), U(.15, .5)))
    s = {"name": f"{NAME}_{i:05d}", "board": b, **boards[b], "wall": int(rng.integers(walls)), "darts": darts, "tilt": tilt, "side": side, "roll": float(rng.normal(0, 3)), "dist": dist, "lamps": lamps,
         "ambient": U(.05, .35), "light": "side", "seed": int(rng.integers(1 << 31)), "off": [U(-.03, .03), U(-.03, .03)], "zoom": U(.88, 1.1)}
    s["gloss"] = max(s["gloss"], .62)  # a lamp across from the phone would shine in the whole board, and sisal doesn't do that
    if darts and rng.random() < .125: s["dark"] = U(3, 6.5)
    return s


def scene(i, boards, walls):
    b = int(rng.integers(len(boards))); main = look_of_darts(); lean = (U(-14, 14), U(-6, 26))
    darts = []
    for p in tips():
        d = dict(main if rng.random() < .88 else look_of_darts()); d.update(x=p[0], y=p[1], yaw=lean[0] + float(rng.normal(0, 9)), pitch=lean[1] + float(rng.normal(0, 8)), roll=U(0, 90), depth=U(3, 9))
        darts.append(d)
    tilt = pick([U(0, 15), U(15, 35), U(35, 50), U(50, 60)], [.44, .35, .14, .07]); side = pick([U(-35, 35), U(145, 215), U(55, 125), U(235, 305)], [.1, .34, .28, .28])  # where the phone stands: 180 is below
    if WORN:
        tilt = pick([U(0, 15), U(15, 35), U(35, 45), U(45, 65)], [.16, .27, .18, .39])
        if darts and rng.random() < .33:  # along the darts, so that a flight hides its own tip
            x, y = math.radians(lean[0] + float(rng.normal(0, 6))), math.radians(lean[1] + float(rng.normal(0, 6)))
            tilt, side = math.degrees(math.acos(math.cos(x) * math.cos(y))), math.degrees(math.atan2(math.sin(x), math.sin(y)))
    dist = U(450, 1500) if rng.random() < .8 else U(1500, 2000)
    kind_l = pick(["hard", "soft", "ring", "two", "mixed", "flash"], [.34, .2, .14, .12, .14, .06]); lamps = []
    def lamp(size, power):
        a, e, r = U(0, 360), pick([U(22, 38), U(38, 78)], [.25, .75]), U(700, 2200)
        if rng.random() < .65: a = U(-80, 80)  # mostly from above
        return {"at": [r * math.cos(math.radians(e)) * math.sin(math.radians(a)), r * math.cos(math.radians(e)) * math.cos(math.radians(a)), r * math.sin(math.radians(e))], "size": size, "power": power * (r / 1000) ** 2, "kelvin": U(2600, 6800)}
    if kind_l in ("hard", "mixed"): lamps.append(lamp(U(3, 25), 1))
    if kind_l in ("soft", "mixed"): lamps.append(lamp(U(200, 600), 1 if kind_l == "soft" else U(.2, .6)))
    if kind_l == "two": lamps += [lamp(U(5, 60), 1), lamp(U(5, 60), U(.3, 1))]
    if kind_l == "flash": lamps.append({"flash": True, "size": 6, "power": (dist / 1000) ** 2, "kelvin": 5600})
    if kind_l == "ring":
        n, R, z, kv = 12, U(330, 420), U(60, 170), U(3500, 6500); lamps += [{"at": [R * math.sin(k * 2 * math.pi / n), R * math.cos(k * 2 * math.pi / n), z], "size": U(30, 60), "power": .10 * (R / 380) ** 2, "kelvin": kv} for k in range(n)]
    return {"name": f"{NAME}_{i:05d}", "board": b, **boards[b], "wall": int(rng.integers(walls)), "darts": darts, "tilt": tilt, "side": side, "roll": float(rng.normal(0, 4)), "dist": dist, "lamps": lamps,
            "ambient": {"hard": U(.04, .3), "flash": U(.03, .2)}.get(kind_l, U(.1, .6)), "light": kind_l, "seed": int(rng.integers(1 << 31)), "off": [U(-.03, .03), U(-.03, .03)], "zoom": U(.88, 1.1)}


os.makedirs(OUT + NAME, exist_ok=True)
if n_boards == 0:  # only loose print, to paste around the board in the DeepDarts photos
    os.makedirs(OUT + "tiles", exist_ok=True)
    for i in range(n_pics):
        p = Image.new("RGBA", (S, S), (0, 0, 0, 0)); stamp.font = pick(FONTS)
        if rng.random() < .6: logo(p, 0, 0, U(5, 14))
        else: stamp(p, pick(WORDS) if rng.random() < .6 else pick(SMALL), 0, 0, U(6, 18), colour(pick([(232, 214, 170), (238, 238, 238), (208, 34, 40), (214, 172, 60)]), 8))
        b = p.getbbox()
        if b: p.crop(b).save(f"{OUT}tiles/{i:04d}.png")
    print("tiles", n_pics); sys.exit()
boards = [board(i) for i in range(n_boards)]
walls = max(6, n_boards // 6)
for i in range(walls): (ground if args.grey else wall)(i)
json.dump([(scene_from_the_side if args.side else scene)(i, boards, walls) for i in range(n_pics)], open(f"{OUT}{NAME}/scenes.json", "w"))
print(NAME, n_boards, "boards", walls, "walls", n_pics, "scenes")
