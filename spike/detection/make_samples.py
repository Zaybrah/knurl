"""Export DeepDarts test images + ground-truth segments and points for the browser benchmark and the lab, and a
fake-camera MJPEG clip (darts landing one by one) for headless end-to-end tests.

Images stay outside the repo (they are CC BY 4.0 DeepDarts data: McNally et al., 2021).
"""
import argparse
import json
import os
import shutil

import cv2
import numpy as np

from board import score_image_points
from dataset import load_split


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--labels", default="../../../knurl-work/data/labels.pkl")
    ap.add_argument("--images", default="../../../knurl-work/data/cropped_images/800")
    ap.add_argument("--out", default="../../../knurl-work/samples")
    ap.add_argument("--n_d1", type=int, default=150)
    ap.add_argument("--n_d2", type=int, default=50)
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    rng = np.random.default_rng(0)
    items = []
    for dset, n in (("d1", args.n_d1), ("d2", args.n_d2)):
        df = load_split(args.labels, dset, "test")
        for i in sorted(rng.choice(len(df), min(n, len(df)), replace=False)):
            row = df.iloc[int(i)]
            xy = np.asarray(row.xy, np.float64)[:, :2] * 800
            darts = [s[0] for s in score_image_points(xy[:4], xy[4:])]
            name = f"{row.img_folder}_{row.img_name}"
            shutil.copy(os.path.join(args.images, row.img_folder, row.img_name), os.path.join(args.out, name))
            items.append({"file": name, "darts": darts, "set": dset, "points": xy[4:].tolist(), "board": xy[:4].tolist()})
    with open(os.path.join(args.out, "labels.json"), "w") as f:
        json.dump(items, f, indent=0)
    print("samples:", len(items))

    # Fake camera: a visit from the D1 test split where darts are added one by one,
    # placed in a 1280x720 frame (board off-centre and smaller, like a phone view).
    df = load_split(args.labels, "d1", "test")
    seq = []
    for i in range(len(df) - 3):
        rows = [df.iloc[i + k] for k in range(4)]
        if [len(r.xy) for r in rows] == [4, 5, 6, 7] and len({r.img_folder for r in rows}) == 1:
            seq = rows
            break
    frames, truth = [], []
    for r in seq:
        img = cv2.imread(os.path.join(args.images, r.img_folder, r.img_name))
        canvas = np.full((720, 1280, 3), 40, np.uint8)
        board = cv2.resize(img, (620, 620), interpolation=cv2.INTER_AREA)
        canvas[60:680, 420:1040] = board
        xy = np.asarray(r.xy, np.float64)[:, :2] * 800
        truth.append([s[0] for s in score_image_points(xy[:4], xy[4:])])
        frames.append(canvas)
    fps, hold = 30, 60  # 2 s per state
    with open(os.path.join(args.out, "fake_camera.mjpeg"), "wb") as f:
        for k, fr in enumerate(frames):
            for j in range(hold):
                out = fr
                if j < 6 and k > 0:  # a few frames of "arm movement" before each new dart
                    out = fr.copy()
                    cv2.rectangle(out, (0, 0), (1280, 720), (90 + 20 * j, 80, 70), -1)
                f.write(cv2.imencode(".jpg", out, [cv2.IMWRITE_JPEG_QUALITY, 85])[1].tobytes())
    with open(os.path.join(args.out, "fake_camera.json"), "w") as f:
        json.dump({"states": truth, "seconds_per_state": hold / fps, "files": [f"{r.img_folder}/{r.img_name}" for r in seq]}, f)
    print("fake camera states:", truth)


if __name__ == "__main__":
    main()
