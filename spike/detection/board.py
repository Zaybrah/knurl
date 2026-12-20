"""Dartboard geometry, scoring and keypoint decoding.

Board coordinates are millimetres with the bull at the origin, x to the right and
y downwards (same orientation as the image). Calibration points sit on the outer
edge of the double ring at the wires between 5/20 (top), 17/3 (bottom),
8/11 (left) and 13/6 (right), in that order, matching the DeepDarts labels.
"""
import math

import numpy as np

# Standard board dimensions (BDO), the same values the DeepDarts paper uses.
R_DOUBLE = 170.0  # bull to outer edge of the double ring
R_TREBLE = 107.4  # bull to outer edge of the treble ring
RING_WIDTH = 10.0  # double and treble ring width, wire apex to apex
R_OUTER_BULL = 15.9
R_INNER_BULL = 6.35

# clockwise from the top
NUMBERS = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5]
CAL_ANGLES_DEG = [99.0, 279.0, 189.0, 9.0]  # maths angles (counter-clockwise from +x)


def calibration_points_mm():
    return np.array(
        [[R_DOUBLE * math.cos(math.radians(a)), -R_DOUBLE * math.sin(math.radians(a))] for a in CAL_ANGLES_DEG],
        dtype=np.float64,
    )


def homography(src, dst):
    """DLT homography mapping 4+ src points to dst points (no OpenCV needed)."""
    src = np.asarray(src, np.float64)
    dst = np.asarray(dst, np.float64)
    rows = []
    for (x, y), (u, v) in zip(src, dst):
        rows.append([-x, -y, -1, 0, 0, 0, u * x, u * y, u])
        rows.append([0, 0, 0, -x, -y, -1, v * x, v * y, v])
    _, _, vt = np.linalg.svd(np.array(rows))
    h = vt[-1].reshape(3, 3)
    return h / h[2, 2]


def apply_h(h, pts):
    pts = np.asarray(pts, np.float64).reshape(-1, 2)
    p = np.c_[pts, np.ones(len(pts))] @ h.T
    return p[:, :2] / p[:, 2:3]


def score_mm(x, y):
    """Return (label, points) for a dart at board position (x, y) in mm."""
    r = math.hypot(x, y)
    if r <= R_INNER_BULL:
        return "DB", 50
    if r <= R_OUTER_BULL:
        return "SB", 25
    if r > R_DOUBLE:
        return "MISS", 0
    angle = math.degrees(math.atan2(-y, x)) % 360.0
    number = NUMBERS[int(((99.0 - angle) % 360.0) // 18.0)]
    if R_DOUBLE - RING_WIDTH <= r:
        return f"D{number}", 2 * number
    if R_TREBLE - RING_WIDTH <= r <= R_TREBLE:
        return f"T{number}", 3 * number
    return f"S{number}", number


def score_image_points(cal_xy, dart_xy):
    """Score darts given image-space calibration points (4x2) and dart tips (Nx2).

    Returns a list of (label, points, board_xy_mm)."""
    h = homography(cal_xy, calibration_points_mm())
    out = []
    if len(dart_xy):
        for bx, by in apply_h(h, dart_xy):
            label, pts = score_mm(bx, by)
            out.append((label, pts, (float(bx), float(by))))
    return out


def decode(peaks, offsets, stride, dart_thresh=0.3, max_darts=3):
    """Decode model outputs for one image.

    peaks: (5, H, W) heatmap after sigmoid and 3x3 peak suppression; channels 0-3
    are calibration points, channel 4 is dart tips. offsets: (2, H, W).
    Returns (cal_xy 4x2, cal_conf 4, dart_xy Nx2, dart_conf N) in input pixels."""
    _, H, W = peaks.shape
    cal = np.zeros((4, 2))
    cal_conf = np.zeros(4)
    for c in range(4):
        idx = int(np.argmax(peaks[c]))
        y, x = divmod(idx, W)
        cal_conf[c] = peaks[c, y, x]
        cal[c] = [(x + offsets[0, y, x]) * stride, (y + offsets[1, y, x]) * stride]
    d = peaks[4].reshape(-1)
    order = np.argsort(-d)[: max_darts * 4]
    darts, conf = [], []
    for idx in order:
        if d[idx] < dart_thresh or len(darts) >= max_darts:
            break
        y, x = divmod(int(idx), W)
        darts.append([(x + offsets[0, y, x]) * stride, (y + offsets[1, y, x]) * stride])
        conf.append(d[idx])
    return cal, cal_conf, np.array(darts).reshape(-1, 2), np.array(conf)
