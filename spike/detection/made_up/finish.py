"""From Blender's picture to what a phone gives: exposure, detail for the distance, sharpening, noise and JPEG.
usage: finish.py <folder> [drop] [--sheet]. `drop` deletes Blender's own pictures. Also writes <folder>.pkl, in the same
form as DeepDarts. It can run while Blender is still busy. Pictures with missing shadows are left out."""
import glob, json, os, sys
import cv2
import numpy as np
import pandas as pd
W = os.environ.get("KNURL_MADE_UP", os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../../knurl-work/synth")).replace("\\", "/") + "/"
kind = sys.argv[1]; drop = "drop" in sys.argv
os.makedirs(f"{W}images/{kind}", exist_ok=True)
rows, dim = [], 0
for lab in sorted(glob.glob(f"{W}{kind}/raw/*.json")):
    name = os.path.basename(lab)[:-5]; d = json.load(open(lab)); s = d["scene"]; jpg = f"{W}images/{kind}/{name}.jpg"
    if d.get("shadows_missing"):
        dim += 1
        if drop and os.path.exists(lab[:-5] + ".png"): os.remove(lab[:-5] + ".png")
        continue
    if not os.path.exists(jpg):
        im = cv2.imread(lab[:-5] + ".png")
        if im is None: continue
        rng = np.random.default_rng(s["seed"]); im = im.astype(np.float32)
        lin = (im / 255) ** 2.2; c = np.array(d["xy"][:4]) * 800; m = np.zeros((800, 800), np.uint8); cv2.fillConvexPoly(m, cv2.convexHull(np.int32(c)), 1)
        lin *= rng.uniform(.42, .8) / max(.02, np.percentile(lin[m > 0], 88))  # the phone sets its exposure by the board
        lin *= 1 + rng.normal(0, .035, 3)
        if "dark" in s:
            # So many halvings of the light of a normal room: the phone makes up for four of them, and the noise grows with all.
            full = 9000 / 2 ** s["dark"]; q = np.clip(lin, 0, 8) * full; lin = np.maximum(q + np.sqrt(q + 16) * rng.standard_normal(lin.shape, np.float32), 0) / 9000 * 2 ** min(s["dark"], 4)
        im = np.clip(lin, 0, 1.25); im = np.where(im > .8, .8 + (im - .8) * .45, im) ** (1 / 2.2) * 255
        im = (im - 118) * rng.uniform(.9, 1.25) + 118 + rng.uniform(-8, 8)
        # A 1080p phone with a view of about 55 degrees: how many of its pixels the 800 of this cut are.
        px = 0.45 * 1000 / (2 * s["dist"] * np.tan(np.radians(27.5))) * 1080; k = np.clip(px * rng.uniform(.8, 1.25) / 800, .3, 1)
        if k < .97: im = cv2.resize(cv2.resize(im, None, fx=k, fy=k, interpolation=cv2.INTER_AREA), (800, 800), interpolation=cv2.INTER_CUBIC)
        if rng.random() < .15:  # not quite still
            n = int(rng.integers(3, 6)); v = np.zeros((n, n), np.float32); v[n // 2] = 1 / n; v = v if rng.random() < .5 else v.T; im = cv2.filter2D(im, -1, v)
        if rng.random() < .6: im += (im - cv2.GaussianBlur(im, (0, 0), rng.uniform(.8, 2))) * rng.uniform(.3, 1.3)
        im += cv2.resize(rng.normal(0, rng.uniform(1, 7), (400, 400, 3)).astype(np.float32), (800, 800)) + rng.normal(0, rng.uniform(.5, 3), im.shape)
        cv2.imwrite(jpg + ".tmp.jpg", np.clip(im, 0, 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, int(rng.integers(62, 94))]); os.replace(jpg + ".tmp.jpg", jpg)
        if drop: os.remove(lab[:-5] + ".png")
    rows.append({"img_folder": kind, "img_name": name + ".jpg", "xy": d["xy"], "tilt": s["tilt"], "light": s["light"]})
pd.DataFrame(rows).to_pickle(f"{W}{kind}.pkl")
print(kind, len(rows), "pictures,", dim, "left out for missing shadows")
if "--sheet" in sys.argv or len(rows) <= 40:
    t = []
    for r in rows[:24]:
        im = cv2.imread(f"{W}images/{kind}/{r['img_name']}")
        for i, (x, y) in enumerate(r["xy"]): cv2.circle(im, (int(x * 800), int(y * 800)), 7, (255, 255, 0) if i < 4 else (255, 0, 255), 1, cv2.LINE_AA)
        t.append(cv2.resize(im, (480, 480), interpolation=cv2.INTER_AREA))
    while len(t) % 4: t.append(np.zeros((480, 480, 3), np.uint8))
    for p in range(0, len(t), 8): cv2.imwrite(f"{W}sheet_{kind}_{p // 8}.jpg", np.vstack([np.hstack(t[i:i + 4]) for i in range(p, min(p + 8, len(t)), 4)]), [1, 88])
