"""The rendered darts and their shadow over the photo, with its light, colour, sharpness and grain. Used by make.py."""
import os, sys
import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "..")]
from board import apply_h, homography
from scenes import CREAM, MM, SIDE, shape

yy, xx = np.mgrid[0:SIDE, 0:SIDE]
SOFT = [.3, .7, 1.1, 1.6, 2.3, 3.6]


def inside(back):
    """Where the photo is: not the black that touches the edge."""
    n, lab, st, _ = cv2.connectedComponentsWithStats((back.max(2) <= 3).astype(np.uint8), connectivity=4); m = np.ones((SIDE, SIDE))
    for i in range(1, n):
        x, y, w, h, area = st[i]
        if area > 1500 and (x == 0 or y == 0 or x + w == SIDE or y + h == SIDE) and area > .5 * w * h * (1 if min(w, h) < 200 else .3): m[lab == i] = 0
    return m


def blur_of(im):
    """How soft the photo is at each place: from its own edges, because a second blur changes a sharp edge more than a soft one."""
    size = lambda x: np.hypot(cv2.Sobel(x, cv2.CV_32F, 1, 0), cv2.Sobel(x, cv2.CV_32F, 0, 1)); g = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY).astype(np.float32); a, b = size(g), size(cv2.GaussianBlur(g, (0, 0), 1.))
    top = (a >= cv2.dilate(a, np.ones((3, 3)))) & (a > np.percentile(a, 90)); r = np.where(top, a / np.maximum(b, 1e-3), 0); ok = top & (r > 1.02)
    s = np.where(ok, 1 / np.sqrt(np.maximum(r * r - 1, 1e-3)), 0).astype(np.float32); near = lambda x: cv2.GaussianBlur(x, (0, 0), 55)
    return np.clip(near(np.minimum(s, 4)) / np.maximum(near(ok.astype(np.float32)), 1e-4), .35, 3.6)


def grain_of(im):
    """The grain of the photo around each place: from the smoothest blocks nearby, because bristles aren't grain."""
    g = im.astype(np.float32); blocks = lambda x: x[:792, :792].reshape(66, 12, 66, 12, 3); b = blocks(g - cv2.GaussianBlur(g, (0, 0), 1.2)).std(axis=(1, 3)); m = blocks(g).mean(axis=(1, 3, 4)); b[(m < 12) | (m > 240)] = np.nan
    if np.isfinite(b).sum() < 90: return np.full((SIDE, SIDE, 3), .8)
    every = np.nanpercentile(b, 12, axis=(0, 1)); out = np.empty((22, 22, 3), np.float32)
    for i in range(22):
        for j in range(22): v = b[max(0, 3 * i - 10):3 * i + 13, max(0, 3 * j - 10):3 * j + 13].reshape(-1, 3); out[i, j] = np.nanpercentile(v, 14, axis=0) if np.isfinite(v).sum() > 90 else every
    return np.clip(cv2.resize(cv2.GaussianBlur(out, (0, 0), 1), (SIDE, SIDE)) * 1.25, .4, 4)


def ring_colours(lin, cal, there):
    """How colourful the photo is: its red and green rings against real ones in the same light."""
    to = homography(MM, cal); v = []
    for k in range(20):
        for r in (102.4, 165):
            x, y = apply_h(to, [[r * np.sin(np.radians(18 * k)), -r * np.cos(np.radians(18 * k))]])[0].round().astype(int)
            if 2 <= x < SIDE - 3 and 2 <= y < SIDE - 3: c = lin[y - 1:y + 2, x - 1:x + 2].mean((0, 1)) / np.maximum(there[y, x], 1e-4); c /= max(c.mean(), 1e-4); v.append(np.ptp(c) / (1.75 if k % 2 else 2.3))
    return float(np.clip(np.median(v), .45, 1.1)) if v else 1.


def contrast_of(lin, cal):
    """1 when dark segments are as dark as they really are (3.5% against 57%), more for a hard photo, less for a hazy one."""
    to = homography(MM, cal); v = [[], []]
    for k in range(20):
        for r in (55, 80, 125, 145):
            x, y = apply_h(to, [[r * np.sin(np.radians(18 * k)), -r * np.cos(np.radians(18 * k))]])[0].round().astype(int)
            if 0 <= x < SIDE and 0 <= y < SIDE: v[k % 2].append(lin[max(0, y - 2):y + 3, max(0, x - 2):x + 3].mean())
    return float(np.clip(np.log(max(np.median(v[0]), 1e-5) / np.median(v[1])) / np.log(.035 / .57), .6, 1.7))


squeeze = lambda x: np.where(x > .7, .7 + (1 - np.exp(-(np.maximum(x, .7) - .7) / .3)) * .3, x)  # what a camera does with bright places
open_up = lambda x: np.where(x > .7, .7 - .3 * np.log(np.maximum(1 - (x - .7) / .3, .04)), x)


def paste(s, back, dart, shade, level):
    """dart: RGBA (0 to 1, light as it is); shade: the light left on the board; level: the light on a grey board. All SIDE x SIDE."""
    rng = np.random.default_rng((s["seed"], 1)); lin = (back / 255.) ** 2.2; cal = np.array(s["xy"][:4]) * SIDE; dart = dart[..., [2, 1, 0, 3]].astype(np.float64)
    at = apply_h(homography(cal, MM), np.c_[xx.ravel(), yy.ravel()]); r = np.linalg.norm(at, axis=1); near = at / 170 * np.minimum(1, .95 / np.maximum(r / 170, 1e-6))[:, None]
    there = open_up(np.exp(np.stack([shape(near) @ np.array(c) for c in s["field"]], 1)).reshape(SIDE, SIDE, 3)[..., ::-1] * s["aged"]); g, colourful = contrast_of(lin, cal), ring_colours(lin, cal, there)
    a = dart[..., 3:]; col = np.maximum(dart[..., :3], 0) / np.maximum(level[..., None] / .5, 1e-6) / np.maximum(a, 1e-3) / CREAM; col = col * np.maximum(col.mean(2, keepdims=True), 1e-4) ** ((g - 1) * .5)
    grey = col.mean(2, keepdims=True); col = squeeze(np.minimum(grey + (col - grey) * colourful, 1.35) * there * .93) * a; shade = shade[..., None].astype(np.float64)
    # Where the point goes in, no light gets to the board; and past the edge of a board without a surround the wall is further back.
    wide = 0 if s.get("spot") == "narrow" else .22  # as_real.py: around a real point it is dark less far
    for d in s["darts"]: away = np.hypot(at[:, 0] - d["x"], at[:, 1] + d["y"]).reshape(SIDE, SIDE); shade = shade * (1 - .5 * np.exp(-(away / 1.5) ** 2) - wide * np.exp(-(away / 4.5) ** 2))[..., None]
    if s["wall"]: shade = 1 - (1 - shade) * np.clip((226 - r.reshape(SIDE, SIDE)) / 3, 0, 1)[..., None]
    soft = np.sqrt(np.maximum((.8 * blur_of(back)) ** 2 - .3 ** 2, .3 ** 2)); share = [np.maximum(0, np.interp(soft, SOFT, np.eye(len(SOFT))[k]))[..., None] for k in range(len(SOFT))]
    blur = lambda x: sum(cv2.GaussianBlur(x, (0, 0), k).reshape(x.shape) * w for k, w in zip(SOFT, share)); m = inside(back)[..., None]; a, col, shade = blur(a) * m, blur(col) * m, (1 - (1 - blur(shade)) * m) ** g
    grain = rng.normal(0, 1, (SIDE, SIDE, 3)) * .6 + rng.normal(0, 1, (SIDE, SIDE, 1)) * .8; grain = cv2.GaussianBlur(grain, (0, 0), max(.45, .45 / min(1, s["scale"]))); grain *= grain_of(back) / grain.std(axis=(0, 1))
    dim = np.where(shade > .995, lin, np.minimum(squeeze(open_up(lin) * shade), lin))
    return np.clip(np.clip(dim * (1 - a) + col, 0, 1) ** (1 / 2.2) * 255 + grain * a, 0, 255).round().astype(np.uint8)
