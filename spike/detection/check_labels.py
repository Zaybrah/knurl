"""Visual check of the board geometry: warp labelled images top-down and draw the rings.

If the drawn rings and wires line up with the real board, the calibration-point
definition and scoring geometry are right. Also prints label statistics.
"""
import argparse
import math
import os

import cv2
import numpy as np
import pandas as pd

from board import (CAL_ANGLES_DEG, NUMBERS, R_DOUBLE, R_INNER_BULL, R_OUTER_BULL, R_TREBLE, RING_WIDTH,
                   calibration_points_mm, score_image_points)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--labels", default="../../../knurl-work/data/labels.pkl")
    ap.add_argument("--images", default="../../../knurl-work/data/cropped_images/800")
    ap.add_argument("--out", default="../../../knurl-work/check_labels.png")
    ap.add_argument("--n", type=int, default=8)
    args = ap.parse_args()
    df = pd.read_pickle(args.labels)
    cal_r = [np.linalg.norm(np.asarray(xy)[:4, :2] - np.asarray(xy)[:4, :2].mean(0), axis=1).mean() for xy in df.xy]
    print("cal radius / crop side: mean %.4f sd %.4f" % (np.mean(cal_r), np.std(cal_r)))
    rng = np.random.default_rng(1)
    picks = list(rng.choice(np.where(df.img_folder.str.startswith("d1"))[0], args.n // 2, replace=False)) + \
        list(rng.choice(np.where(df.img_folder.str.startswith("d2"))[0], args.n - args.n // 2, replace=False))
    S, scale = 400, 400 / (2 * 190.0)  # px per mm in the top-down view
    tiles = []
    for i in picks:
        row = df.iloc[i]
        img = cv2.imread(os.path.join(args.images, row.img_folder, row.img_name))
        h, w = img.shape[:2]
        xy = np.asarray(row.xy, np.float64)[:, :2] * [w, h]
        dst = calibration_points_mm() * scale + S / 2
        H = cv2.getPerspectiveTransform(xy[:4].astype(np.float32), dst.astype(np.float32))
        top = cv2.warpPerspective(img, H, (S, S))
        c = (S // 2, S // 2)
        for r in (R_DOUBLE, R_DOUBLE - RING_WIDTH, R_TREBLE, R_TREBLE - RING_WIDTH, R_OUTER_BULL, R_INNER_BULL):
            cv2.circle(top, c, int(round(r * scale)), (0, 255, 255), 1, cv2.LINE_AA)
        for k in range(20):
            a = math.radians(99 - 18 * k)
            p0 = (int(c[0] + R_OUTER_BULL * scale * math.cos(a)), int(c[1] - R_OUTER_BULL * scale * math.sin(a)))
            p1 = (int(c[0] + R_DOUBLE * scale * math.cos(a)), int(c[1] - R_DOUBLE * scale * math.sin(a)))
            cv2.line(top, p0, p1, (0, 255, 255), 1, cv2.LINE_AA)
        darts = xy[4:]
        labels = [s[0] for s in score_image_points(xy[:4], darts)]
        if len(darts):
            pts = cv2.perspectiveTransform(darts.reshape(-1, 1, 2).astype(np.float32), H).reshape(-1, 2)
            for (x, y), lab in zip(pts, labels):
                cv2.circle(top, (int(x), int(y)), 4, (0, 0, 255), -1)
                cv2.putText(top, lab, (int(x) + 5, int(y) - 5), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 255), 2)
        small = cv2.resize(img, (S, S))
        for (x, y) in xy * (S / w):
            cv2.circle(small, (int(x), int(y)), 4, (0, 255, 0), -1)
        cv2.putText(small, row.img_folder, (5, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 255, 0), 2)
        tiles.append(np.hstack([small, top]))
    grid = np.vstack([np.hstack(tiles[k:k + 2]) for k in range(0, len(tiles), 2)])
    cv2.imwrite(args.out, grid)
    print("wrote", args.out, grid.shape)


if __name__ == "__main__":
    main()
