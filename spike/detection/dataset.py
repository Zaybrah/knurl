"""DeepDarts dataset loading, augmentation and CenterNet-style targets."""
import math
import os
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from itertools import islice

import cv2
import numpy as np
import pandas as pd
import torch
from torch.utils.data import Dataset, default_collate

# DeepDarts train/val/test splits (folder names), as used in the DeepDarts paper; the folder
# lists come from the paper's code repository (facts needed for comparable results, not code).
SPLITS = {
    "d1": {
        "val": ["d1_02_06_2020", "d1_02_16_2020", "d1_02_22_2020"],
        "test": ["d1_03_03_2020", "d1_03_19_2020", "d1_03_23_2020", "d1_03_27_2020",
                 "d1_03_28_2020", "d1_03_30_2020", "d1_03_31_2020"],
    },
    "d2": {
        "val": ["d2_02_03_2021", "d2_02_05_2021"],
        "test": ["d2_03_03_2020", "d2_02_10_2021", "d2_02_03_2021_2"],
    },
}

NUM_CLASSES = 5  # 4 calibration points + dart tip
MAX_POINTS = 8


def load_split(labels_path, dataset, split):
    df = pd.read_pickle(labels_path)
    df = df[df.img_folder.str.startswith(dataset + "_")]
    held_out = SPLITS[dataset]["val"] + SPLITS[dataset]["test"]
    if split == "train":
        return df[~df.img_folder.isin(held_out)].reset_index(drop=True)
    return df[df.img_folder.isin(SPLITS[dataset][split])].reset_index(drop=True)


def random_turn(rng, most=180):
    """How far a board is turned in the picture, in degrees: mostly a little, often up to 45, and sometimes any angle (`most`)."""
    kind = rng.uniform()
    if most <= 45:
        return rng.uniform(-10, 10) if kind < 0.6 else rng.uniform(-most, most)
    return rng.uniform(-10, 10) if kind < 0.6 else rng.uniform(-45, 45) if kind < 0.9 else rng.uniform(-180, 180)


def upright(xy):
    """Turns a picture around the bull so that the 20 is at the top. `xy`: its points in pixels, the four on the board first."""
    from board import apply_h, calibration_points_mm, homography
    (x, y), (a, b) = apply_h(homography(calibration_points_mm(), xy[:4]), [[0, 0], [0, -107]])
    c, s = np.array([y - b, a - x]) / math.hypot(a - x, b - y)
    return np.array([[c, s, x - c * x - s * y], [-s, c, y + s * x - c * y], [0, 0, 1]])


def random_homography(size, rng, turned=False, most=180):
    c = size / 2.0
    ang = math.radians(random_turn(rng, most) if turned else rng.uniform(-10, 10))
    s = math.exp(rng.uniform(math.log(0.75), math.log(1.15)))
    tx, ty = rng.uniform(-0.07, 0.07, 2) * size
    a = np.array([[s * math.cos(ang), -s * math.sin(ang), 0], [s * math.sin(ang), s * math.cos(ang), 0], [0, 0, 1]])
    t1 = np.array([[1, 0, -c], [0, 1, -c], [0, 0, 1]], np.float64)
    t2 = np.array([[1, 0, c + tx], [0, 1, c + ty], [0, 0, 1]], np.float64)
    sim = t2 @ a @ t1
    src = np.float32([[0, 0], [size, 0], [size, size], [0, size]])
    dst = src.copy()
    if rng.uniform() < 0.7:
        dst += rng.uniform(-0.1, 0.1, (4, 2)).astype(np.float32) * size
    if rng.uniform() < 0.4:
        # foreshortening of one side: a camera to the side of / above / below the board
        k = rng.uniform(0.6, 1.0)
        side = rng.integers(4)
        i, j = [(0, 3), (1, 2), (0, 1), (3, 2)][side]
        axis = 1 if side < 2 else 0
        mid = (dst[i, axis] + dst[j, axis]) / 2
        dst[i, axis] = mid + (dst[i, axis] - mid) * k
        dst[j, axis] = mid + (dst[j, axis] - mid) * k
    p = cv2.getPerspectiveTransform(src, dst).astype(np.float64)
    return p @ sim


def photometric(img, rng):
    img = img.astype(np.float32)
    if rng.uniform() < 0.8:
        hsv = cv2.cvtColor(img / 255.0, cv2.COLOR_RGB2HSV)
        hsv[..., 0] = (hsv[..., 0] + rng.uniform(-8, 8)) % 360
        hsv[..., 1] *= rng.uniform(0.6, 1.4)
        img = cv2.cvtColor(np.clip(hsv, 0, [360, 1, 1]).astype(np.float32), cv2.COLOR_HSV2RGB) * 255.0
    if rng.uniform() < 0.8:
        img = (img - 128) * rng.uniform(0.65, 1.35) + 128 + rng.uniform(-40, 40)
        img = img * rng.uniform(0.9, 1.1, 3)  # white balance
    if rng.uniform() < 0.3:
        g = rng.uniform(0.7, 1.4)
        img = 255.0 * (np.clip(img, 0, 255) / 255.0) ** g
    if rng.uniform() < 0.25:
        k = int(rng.choice([3, 5]))
        img = cv2.GaussianBlur(img, (k, k), 0)
    if rng.uniform() < 0.25:
        img = img + rng.normal(0, rng.uniform(2, 10), img.shape)
    return np.clip(img, 0, 255).astype(np.float32)


def paste_print(img, xy, tiles, rng):
    """Loose print around the double ring, lying in the plane of the board. Not close to a dart's tip."""
    from board import calibration_points_mm, homography, apply_h
    to_px = homography(calibration_points_mm(), xy[:4])
    to_mm = np.linalg.inv(to_px)
    tips = apply_h(to_mm, xy[4:]) if len(xy) > 4 else np.zeros((0, 2))
    h, w = img.shape[:2]
    out = img.copy()
    dim = rng.uniform(0.45, 1.0)
    for _ in range(int(rng.integers(1, 7))):
        t = tiles[int(rng.integers(len(tiles)))]
        th, tw = t.shape[:2]
        r, a = rng.uniform(176, 206), rng.uniform(0, 2 * math.pi)
        c = np.array([r * math.sin(a), -r * math.cos(a)])
        if len(tips) and np.min(np.hypot(*(tips - c).T)) < 22:
            continue
        turn = a + rng.choice([0, math.pi, rng.uniform(-1, 1)])
        s = rng.uniform(0.7, 1.4) / 4.0  # the tiles have 4 pixels per mm
        m = np.array([[s * math.cos(turn), -s * math.sin(turn), c[0]], [s * math.sin(turn), s * math.cos(turn), c[1]], [0, 0, 1]])
        m = to_px @ m @ np.array([[1, 0, -tw / 2], [0, 1, -th / 2], [0, 0, 1]])
        # Only the piece of the photo that it covers.
        box = apply_h(m, [[0, 0], [tw, 0], [tw, th], [0, th]])
        x0, y0 = np.maximum(np.floor(box.min(0)).astype(int) - 1, 0)
        x1, y1 = np.minimum(np.ceil(box.max(0)).astype(int) + 2, [w, h])
        if x1 - x0 < 2 or y1 - y0 < 2:
            continue
        m = np.array([[1, 0, -x0], [0, 1, -y0], [0, 0, 1]], np.float64) @ m
        q = cv2.warpPerspective(t, m, (int(x1 - x0), int(y1 - y0)), flags=cv2.INTER_AREA).astype(np.float32)
        k = q[..., 3:] / 255
        part = out[y0:y1, x0:x1]
        out[y0:y1, x0:x1] = (part * (1 - k) + q[..., :3] * dim * k).astype(np.uint8)
    return out


def draw_gaussian(heat, cx, cy, sigma):
    h, w = heat.shape
    r = int(3 * sigma + 1)
    x0, x1 = max(0, cx - r), min(w, cx + r + 1)
    y0, y1 = max(0, cy - r), min(h, cy + r + 1)
    if x0 >= x1 or y0 >= y1:
        return
    ys, xs = np.mgrid[y0:y1, x0:x1]
    g = np.exp(-((xs - cx) ** 2 + (ys - cy) ** 2) / (2 * sigma**2))
    heat[y0:y1, x0:x1] = np.maximum(heat[y0:y1, x0:x1], g)


SPOT = 2.0  # cells around a place on a dart where a false tip weighs more; a peak of the model is about as large
KEEP_MM = 4.0  # not this close to a real tip: there a peak is a tip that is a little off


def mark_places(places, tips, cal, hs, stride):
    """A map with 1 at the places on the darts, all in input pixels. `cal`: the four points on the double ring."""
    out = np.zeros((hs, hs), np.float32)
    ys, xs = np.mgrid[0:hs, 0:hs]
    # The middle of a cell is where its peak would put a tip, on average.
    xs, ys = (xs + 0.5) * stride, (ys + 0.5) * stride
    for x, y in places:
        out[np.hypot(xs - x, ys - y) <= SPOT * stride] = 1
    if len(tips) and out.any():
        from board import apply_h, calibration_points_mm, homography
        to_mm = homography(cal, calibration_points_mm())
        at = np.argwhere(out > 0)
        mm = apply_h(to_mm, (at[:, ::-1] + 0.5) * stride)
        near = np.min(np.linalg.norm(mm[:, None] - apply_h(to_mm, tips)[None], axis=2), axis=1) < KEEP_MM
        out[tuple(at[near].T)] = 0
    return out


class ThreadLoader:
    """Shuffled batches prepared by threads in this process. On Windows every DataLoader worker
    process loads its own torch (about 1.8 GB of commit each with the XPU build); threads share one.
    OpenCV and NumPy release the GIL for the heavy work, so threads still run in parallel.

    A yielded batch is overwritten once the next one is requested. Fresh batches would be allocated
    in a loader thread and freed in the main thread, which PyTorch's allocator only does in bursts."""

    def __init__(self, ds, batch_size, sampler, workers):
        self.ds, self.batch_size, self.sampler, self.workers = ds, batch_size, sampler, workers
        self.skip = 0  # batches of the next pass already done before a mid-epoch resume

    def __len__(self):
        return len(self.sampler) // self.batch_size

    def _batch(self, idx, buf=None):
        if buf is None:
            return default_collate([self.ds[i] for i in idx])
        img, tgt = buf
        for j, i in enumerate(idx):
            x, t = self.ds[i]
            img[j].copy_(x)
            for k, v in t.items():
                tgt[k][j].copy_(v)
        return buf

    def __iter__(self):
        order = list(self.sampler)
        batches = (order[k * self.batch_size:(k + 1) * self.batch_size] for k in range(self.skip, len(self)))
        self.skip = 0
        with ThreadPoolExecutor(self.workers) as pool:
            queue = deque(pool.submit(self._batch, b) for b in islice(batches, self.workers + 1))
            while queue:
                batch = queue.popleft().result()
                yield batch
                queue.extend(pool.submit(self._batch, b, batch) for b in islice(batches, 1))


class DartsDataset(Dataset):
    def __init__(self, df, img_root, size=512, stride=4, train=False, sigma=1.5, seed=0, tiles=None, turned=False):
        self.tiles = tiles
        self.turned = turned
        self.most = 180  # with `turned`: how far at most, in degrees
        self.straight = ()  # sets whose boards never hang far turned, because their numbers can't be read
        self.upright = False  # put every board upright first, also when it hangs turned in the photo
        self.places = None  # {picture: places on its darts (0 to 1)}; {} for photos of which nobody knows them
        self.df = df
        self.img_root = img_root
        self.size = size
        self.stride = stride
        self.train = train
        self.sigma = sigma
        self.seed = seed

    def __len__(self):
        return len(self.df)

    def load(self, i):
        row = self.df.iloc[i]
        img = cv2.imread(os.path.join(self.img_root, row.img_folder, row.img_name), cv2.IMREAD_COLOR)
        if img is None:
            raise FileNotFoundError(row.img_name)
        img = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
        h, w = img.shape[:2]
        xy = np.asarray(row.xy, np.float64)[:, :2] * [w, h]
        return img, xy

    def __getitem__(self, i):
        # Persistent DataLoader workers keep their own copy of this dataset, so attributes set
        # in the main process (like an epoch counter) never reach them. Draw from torch's
        # per-worker generator instead, which advances across epochs.
        rng = np.random.default_rng((self.seed, i, int(torch.randint(0, 2**31 - 1, (1,))))) if self.train else None
        img, xy = self.load(i)
        h, w = img.shape[:2]
        m = np.diag([self.size / w, self.size / h, 1.0])
        if self.train and self.tiles and rng.uniform() < 0.5:
            img = paste_print(img, xy, self.tiles, rng)
        if self.upright:
            m = m @ upright(xy)
        if self.train:
            turned = self.turned and self.df.iloc[i].img_folder not in self.straight
            m = random_homography(self.size, rng, turned, self.most) @ m
        border = tuple(int(v) for v in rng.integers(0, 256, 3)) if self.train else (0, 0, 0)
        img = cv2.warpPerspective(img, m, (self.size, self.size), flags=cv2.INTER_AREA if not self.train else cv2.INTER_LINEAR,
                                  borderMode=cv2.BORDER_CONSTANT, borderValue=border)
        def warp(at):
            p = np.c_[at, np.ones(len(at))] @ m.T
            return p[:, :2] / p[:, 2:3]

        pts = warp(xy)
        if self.train:
            img = photometric(img, rng)
        img = torch.from_numpy(np.ascontiguousarray(img.transpose(2, 0, 1))).float() / 255.0

        hs = self.size // self.stride
        heat = np.zeros((NUM_CLASSES, hs, hs), np.float32)
        ind = np.zeros(MAX_POINTS, np.int64)
        off = np.zeros((MAX_POINTS, 2), np.float32)
        mask = np.zeros(MAX_POINTS, np.float32)
        k = 0
        for j, (x, y) in enumerate(pts):
            cls = j if j < 4 else 4
            fx, fy = x / self.stride, y / self.stride
            ix, iy = int(math.floor(fx)), int(math.floor(fy))
            if not (0 <= ix < hs and 0 <= iy < hs):
                continue
            draw_gaussian(heat[cls], ix, iy, self.sigma)
            if k < MAX_POINTS:
                ind[k] = iy * hs + ix
                off[k] = [fx - ix, fy - iy]
                mask[k] = 1
                k += 1
        gt_xy = np.full((MAX_POINTS, 2), -1, np.float32)
        gt_xy[: min(len(pts), MAX_POINTS)] = pts[:MAX_POINTS]
        tgt = {
            "heat": torch.from_numpy(heat),
            "ind": torch.from_numpy(ind),
            "off": torch.from_numpy(off),
            "mask": torch.from_numpy(mask),
            "xy": torch.from_numpy(gt_xy),
            "n": torch.tensor(len(pts)),
        }
        if self.places is not None:
            row = self.df.iloc[i]
            on = self.places.get(f"{row.img_folder}/{row.img_name}")
            on = np.zeros((0, 2)) if on is None else warp(np.asarray(on, np.float64) * [w, h])
            tgt["on_darts"] = torch.from_numpy(mark_places(on, pts[4:], pts[:4], hs, self.stride))
        return img, tgt
