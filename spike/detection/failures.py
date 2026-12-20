"""Render failure examples: ground truth (green) vs prediction (red) with segment labels."""
import argparse
import json
import os

import cv2
import numpy as np
import torch

from board import score_image_points
from dataset import DartsDataset, load_split
from evaluate import labels_for, run_model
from model import DartNet


def draw(img, cal, darts, labels, color, offset):
    for x, y in cal:
        cv2.drawMarker(img, (int(x), int(y)), color, cv2.MARKER_CROSS, 14, 2)
    for (x, y), lab in zip(darts, labels):
        cv2.circle(img, (int(x), int(y)), 6, color, 2)
        cv2.putText(img, lab, (int(x) + 8, int(y) + offset), cv2.FONT_HERSHEY_SIMPLEX, 0.6, color, 2)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", required=True)
    ap.add_argument("--labels", default="../../../knurl-work/data/labels.pkl")
    ap.add_argument("--images", default="../../../knurl-work/data/cropped_images/800")
    ap.add_argument("--split", default="test")
    ap.add_argument("--thresh", type=float, default=0.3)
    ap.add_argument("--n", type=int, default=8)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    ck = torch.load(args.ckpt, map_location="cpu")
    net = DartNet(pretrained=False)
    net.load_state_dict(ck["model"])
    net.eval()
    size = ck.get("size", 512)
    tiles, notes = [], []
    for dset, n in (("d1", args.n // 2), ("d2", args.n - args.n // 2)):
        ds = DartsDataset(load_split(args.labels, dset, args.split), args.images, size=size)
        recs = run_model(net, ds, dart_thresh=args.thresh)
        bad = [i for i, r in enumerate(recs) if sorted(labels_for(r["gt_cal"], r["gt_darts"])) != sorted(labels_for(r["cal"], r["darts"]))]
        rng = np.random.default_rng(0)
        for i in sorted(rng.choice(bad, min(n, len(bad)), replace=False)):
            r = recs[i]
            img = (ds[i][0].numpy().transpose(1, 2, 0) * 255).astype(np.uint8)[:, :, ::-1].copy()
            gl, pl = labels_for(r["gt_cal"], r["gt_darts"]), labels_for(r["cal"], r["darts"])
            draw(img, r["gt_cal"], r["gt_darts"], gl, (0, 220, 0), -8)
            draw(img, r["cal"], r["darts"], pl, (0, 0, 255), 20)
            name = f"{ds.df.img_folder[i]}/{ds.df.img_name[i]}"
            cv2.putText(img, f"{dset} truth {' '.join(gl)} | model {' '.join(pl)}", (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 2)
            tiles.append(cv2.resize(img, (400, 400), interpolation=cv2.INTER_AREA))
            notes.append({"image": name, "truth": gl, "model": pl})
    while len(tiles) % 4:
        tiles.append(np.zeros_like(tiles[0]))
    grid = np.vstack([np.hstack(tiles[k:k + 4]) for k in range(0, len(tiles), 4)])
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    if not cv2.imwrite(args.out, grid):
        raise OSError(f"could not write {args.out}")
    with open(os.path.splitext(args.out)[0] + ".json", "w") as f:
        json.dump(notes, f, indent=1)
    print("wrote", args.out, len(notes), "examples")


if __name__ == "__main__":
    main()
