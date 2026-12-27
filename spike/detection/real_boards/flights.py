"""Prints and wear for made-up flights. One print for a player's set, other wear on every wing of every dart. Names and logos are made up."""
import math
import cv2, numpy as np
from PIL import Image, ImageDraw, ImageFont
# The words and typefaces of `check` are not in the training.
FONTS = {"train": ("arialbd", "impact", "bahnschrift", "verdanab", "georgiab", "trebucbd", "ariblk"), "check": ("cambriab", "candarab", "corbelb", "constanb", "framd", "timesbd")}
WORDS = {"train": "NORDAX VELTRIX ARROWEL MASTRON KESTREL TUNGSTAR DRAVEN SIXWAY CORETEC HALDEN FLYTE ONYX MERIDIAN PRIMO REDLINE STEEL 180 PRO ACE".split(), "check": "WOLVEN ASTORIA QUIVER HARBOUR ZENTRA FALCO MARLOW TENOR GUILD VANTA TOP".split()}
S = 256  # one wing: from the front to the back of the flight, and from the shaft outwards


def design(rng, a, b, words="train"):
    """The print of a set. a and b: linear colours between 0 and 1."""
    srgb = lambda c: tuple(int(255 * max(0, min(1, v)) ** (1 / 2.2)) for v in c); a, b = srgb(a), srgb(b); U = rng.uniform; im = Image.new("RGB", (S * 2, S * 2), a); d = ImageDraw.Draw(im); n = S * 2; light = (238, 238, 232) if sum(a) < 380 else (24, 24, 26); second = b if sum(abs(x - y) for x, y in zip(a, b)) > 90 else light
    kind = rng.choice(["plain", "bars", "word", "mark", "fade", "blocks", "edge"], p=[.14, .13, .28, .17, .1, .1, .08])
    if kind == "bars":
        w, tilt = int(U(24, 90)), U(-160, 160)
        for x in range(-200, n + 200, w * 2): d.polygon([(x, 0), (x + w, 0), (x + w + tilt, n), (x + tilt, n)], fill=second)
    if kind == "fade": g = np.linspace(0, 1, n)[None, :, None] ** U(.6, 1.6); im = Image.fromarray((np.array(im) * (1 - g) + np.array(second) * g).astype(np.uint8)); d = ImageDraw.Draw(im)
    if kind == "blocks":
        for _ in range(int(U(3, 7))): x, y = U(-60, n), U(-60, n); d.polygon([(x + U(-120, 120), y + U(-120, 120)) for _ in range(int(U(3, 6)))], fill=second if rng.random() < .7 else light)
    if kind == "edge": d.rectangle((0, int(n * U(.7, .85)), n, n), fill=second)
    if kind in ("word", "fade", "edge") or rng.random() < .3:
        f = ImageFont.truetype("C:/Windows/Fonts/" + str(rng.choice(FONTS[words])) + ".ttf", int(U(70, 150))); t = str(rng.choice(WORDS[words])); w = f.getlength(t); layer = Image.new("RGBA", (int(w) + 30, 200), (0, 0, 0, 0)); ImageDraw.Draw(layer).text((15, 10), t, font=f, fill=(*second, 255)); layer = layer.rotate(float(rng.choice([0, 0, 90, 180, U(-30, 30)])), expand=True); k = min(1, n * .9 / max(layer.size)); layer = layer.resize((max(1, int(layer.width * k)), max(1, int(layer.height * k)))); im.paste(layer, (int((n - layer.width) * U(.3, .8)), int((n - layer.height) * U(.2, .8))), layer)
    if kind == "mark":
        cx, cy, r = n * U(.45, .7), n * U(.35, .6), n * U(.16, .3); shape = rng.choice(["star", "shield", "ring", "bolt"])
        if shape == "star": d.polygon([(cx + r * (1 if i % 2 else .45) * math.sin(i * math.pi / 5), cy + r * (1 if i % 2 else .45) * math.cos(i * math.pi / 5)) for i in range(10)], fill=second)
        if shape == "shield": d.polygon([(cx - r, cy - r), (cx + r, cy - r), (cx + r, cy + r * .2), (cx, cy + r * 1.2), (cx - r, cy + r * .2)], fill=second); d.polygon([(cx - r * .6, cy - r * .6), (cx + r * .6, cy - r * .6), (cx, cy + r * .7)], fill=light)
        if shape == "ring": d.ellipse((cx - r, cy - r, cx + r, cy + r), outline=second, width=int(r * .3)); d.ellipse((cx - r * .3, cy - r * .3, cx + r * .3, cy + r * .3), fill=light)
        if shape == "bolt": d.polygon([(cx - r, cy + r * .2), (cx + r * .3, cy - r), (cx, cy - r * .1), (cx + r, cy - r * .2), (cx - r * .3, cy + r), (cx, cy + r * .1)], fill=second)
    return np.array(im.resize((S, S), Image.LANCZOS)).astype(np.float32)


def worn(rng, print_, wear):
    """The same print on one dart: four wings beside each other, each with its own scratches, creases, dirt and pale edges."""
    out = []
    for w in range(4):
        im = (print_ if rng.random() < .9 else print_[::-1]).copy(); U = rng.uniform; soft = lambda c, a: cv2.resize(rng.normal(0, a, (c, c)).astype(np.float32), (S, S), interpolation=cv2.INTER_CUBIC)[..., None]
        im *= 1 + soft(5, .07) + soft(40, .025); yy, xx = np.mgrid[0:S, 0:S].astype(np.float32); m = np.zeros((S, S), np.uint8)
        for _ in range(int(rng.poisson(9 * wear))): x, y, a, l = U(0, S), U(0, S), U(0, 6.28), U(8, 70); cv2.line(m, (int(x), int(y)), (int(x + l * math.cos(a)), int(y + l * math.sin(a))), int(U(50, 170)), 1, cv2.LINE_AA)
        im += (np.array([232, 232, 226]) - im) * (m[..., None] / 255.)
        for _ in range(int(rng.poisson(1.1 * wear))):  # a crease: light on one side, dark on the other
            a, c = U(0, 3.14), U(.25, .8) * S; e = xx * math.cos(a) + yy * math.sin(a) - c * (math.cos(a) + math.sin(a)); k = U(.12, .35); im *= 1 + k * (np.exp(-((e - 1.5) / 2) ** 2) - np.exp(-((e + 2) / 3) ** 2))[..., None]
        edge = np.clip((yy - S * U(.86, .97)) / (S * .06), 0, 1) * np.clip(.4 + soft(24, .5)[..., 0], 0, 1) * wear * .6; im += (np.array([225, 225, 220]) - im) * edge[..., None]
        for _ in range(int(rng.poisson(14 * wear))): cv2.circle(im, (int(U(0, S)), int(U(0, S))), int(U(1, 3)), tuple(float(v) for v in im.mean((0, 1)) * U(.3, .7)), -1, cv2.LINE_AA)
        grey = im.mean(2, keepdims=True); im = grey + (im - grey) * U(.72, 1) ; out.append(im)
    return np.clip(np.hstack(out), 0, 255).astype(np.uint8)
