"""Evaluate a checkpoint on DeepDarts splits: per-dart and per-visit accuracy."""
import argparse
import json
import time

import numpy as np
import torch
from scipy.optimize import linear_sum_assignment

from board import apply_h, calibration_points_mm, decode, homography, score_image_points
from dataset import DartsDataset, load_split
from model import DartNet, DartNetExport


def labels_for(cal, darts):
    try:
        return [s[0] for s in score_image_points(cal, darts)]
    except (np.linalg.LinAlgError, ValueError):  # degenerate homography (NaN positions)
        return ["MISS"] * len(darts)


def wilson(k, n, z=1.96):
    """95% Wilson score interval for k successes out of n; (0, 1) when there is no data."""
    if n == 0:
        return (0.0, 1.0)
    p = k / n
    c = (p + z * z / (2 * n)) / (1 + z * z / n)
    h = z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return (float(max(0.0, c - h)), float(min(1.0, c + h)))


def points_for(labels):
    total = 0
    for lab in labels:
        if lab == "DB":
            total += 50
        elif lab == "SB":
            total += 25
        elif lab != "MISS":
            total += {"S": 1, "D": 2, "T": 3}[lab[0]] * int(lab[1:])
    return total


CAL_THRESH = 0.2  # calibration confidence below which the board counts as not found (as in detector.ts)
MATCH_PX = 40  # input pixels (about 35 mm at 512 px, 28 mm at 640 px): further apart is a miss plus an extra


def evaluate_outputs(records):
    """records: list of dicts with gt_cal, gt_darts, cal, darts (image pixels).

    per_dart_acc: true darts with a one-to-one matched prediction within MATCH_PX in the
    same segment. The errors split into missed darts (no prediction within MATCH_PX, or
    the board not found), wrong segments (matched, different segment) and extra predictions.
    """
    n_darts = correct = extra = missed = wrong_seg = no_board = 0
    visits_ok = pcs_ok = 0
    cal_err, err_mm, wrong_err_mm = [], [], []
    failures = []
    for i, r in enumerate(records):
        gt_lab = labels_for(r["gt_cal"], r["gt_darts"])
        darts = r["darts"]
        # same rule as the browser detector: no board, no darts
        if "cal_conf" in r and np.min(r["cal_conf"]) < CAL_THRESH:
            no_board += 1
            darts = darts[:0]
        pr_lab = labels_for(r["cal"], darts)
        cal_err.append(np.linalg.norm(r["cal"] - r["gt_cal"], axis=1).mean())
        n_darts += len(gt_lab)
        close = 0
        if len(gt_lab) and len(pr_lab):
            d = np.linalg.norm(r["gt_darts"][:, None] - darts[None], axis=2)
            # cap far pairs first, so the assignment maximises the number of close matches
            gi, pi = linear_sum_assignment(np.where(d > MATCH_PX, 1e6, d))
            to_mm = homography(r["gt_cal"], calibration_points_mm())
            for g, p in zip(gi, pi):
                if d[g, p] > MATCH_PX:  # too far apart to be the same dart
                    continue
                close += 1
                same = gt_lab[g] == pr_lab[p]
                correct += same
                a, b = apply_h(to_mm, [r["gt_darts"][g], darts[p]])
                err_mm.append(float(np.linalg.norm(a - b)))
                if not same:
                    wrong_seg += 1
                    wrong_err_mm.append(err_mm[-1])
        extra += len(pr_lab) - close
        missed += len(gt_lab) - close
        ok = sorted(gt_lab) == sorted(pr_lab)
        visits_ok += ok
        pcs_ok += points_for(gt_lab) == points_for(pr_lab)
        if not ok:
            failures.append({"i": i, "gt": gt_lab, "pred": pr_lab})
    return {
        "images": len(records),
        "darts": n_darts,
        "per_dart_acc": correct / max(1, n_darts),
        "per_dart_correct": correct,
        "per_dart_ci95": wilson(correct, n_darts),
        "missed_darts": missed,
        "boards_not_found": no_board,
        "wrong_segment_darts": wrong_seg,
        "tip_error_mm_median": float(np.median(err_mm)) if err_mm else None,
        "tip_error_mm_p95": float(np.percentile(err_mm, 95)) if err_mm else None,
        "wrong_segment_tip_error_mm_median": float(np.median(wrong_err_mm)) if wrong_err_mm else None,
        "extra_darts": extra,
        "visit_acc": visits_ok / max(1, len(records)),
        "pcs": pcs_ok / max(1, len(records)),
        "cal_err_px": float(np.mean(cal_err)),
        "failures": failures,
    }


@torch.no_grad()
def run_model(net, ds, batch=16, dart_thresh=0.3, stride=4, device="cpu", workers=2):
    exp = DartNetExport(net).eval()
    loader = torch.utils.data.DataLoader(ds, batch_size=batch, num_workers=workers)
    records = []
    for img, tgt in loader:
        peaks, off = (t.float().cpu() for t in exp(img.to(device)))
        for b in range(img.shape[0]):
            n = int(tgt["n"][b])
            xy = tgt["xy"][b, :n].numpy().astype(np.float64)
            cal, cal_conf, darts, conf = decode(peaks[b].numpy(), off[b].numpy(), stride, dart_thresh)
            records.append({"gt_cal": xy[:4], "gt_darts": xy[4:], "cal": cal, "darts": darts,
                            "cal_conf": cal_conf, "conf": conf})
    return records


def run_onnx(path, ds, dart_thresh=0.3, stride=4, threads=4, max_darts=3):
    """Run an exported ONNX model one image at a time on the CPU; also returns ms per image."""
    import onnxruntime as ort

    so = ort.SessionOptions()
    so.intra_op_num_threads = threads
    sess = ort.InferenceSession(path, so, providers=["CPUExecutionProvider"])
    records, times = [], []
    for i in range(len(ds)):
        img, tgt = ds[i]
        x = img.unsqueeze(0).numpy()
        t = time.perf_counter()
        peaks, off = sess.run(None, {"image": x})
        times.append((time.perf_counter() - t) * 1000)
        n = int(tgt["n"])
        xy = tgt["xy"][:n].numpy().astype(np.float64)
        cal, cal_conf, darts, conf = decode(peaks[0], off[0], stride, dart_thresh, max_darts)
        records.append({"gt_cal": xy[:4], "gt_darts": xy[4:], "cal": cal, "darts": darts, "cal_conf": cal_conf, "conf": conf})
    return records, times


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", default=None)
    ap.add_argument("--onnx", default=None, help="evaluate an exported ONNX file instead of a checkpoint")
    ap.add_argument("--size", type=int, default=512)
    ap.add_argument("--labels", default="../../../knurl-work/data/labels.pkl")
    ap.add_argument("--images", default="../../../knurl-work/data/cropped_images/800")
    ap.add_argument("--split", default="test")
    ap.add_argument("--thresh", type=float, default=0.3)
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--out", default=None)
    ap.add_argument("--sweep", default=None, help="comma-separated dart thresholds to compare (each >= --thresh)")
    args = ap.parse_args()
    torch.set_num_threads(args.threads)
    if args.onnx:
        size = args.size
    else:
        ck = torch.load(args.ckpt, map_location="cpu")
        net = DartNet(pretrained=False)
        net.load_state_dict(ck["model"])
        net.eval()
        size = ck.get("size", 512)
    results = {}
    for dset in ("d1", "d2"):
        ds = DartsDataset(load_split(args.labels, dset, args.split), args.images, size=size)
        t = time.time()
        if args.onnx:
            recs, times = run_onnx(args.onnx, ds, dart_thresh=args.thresh, threads=args.threads)
        else:
            recs, times = run_model(net, ds, dart_thresh=args.thresh), []
        res = evaluate_outputs(recs)
        res["seconds"] = time.time() - t
        if args.sweep:
            # decode keeps the top darts above --thresh sorted by confidence, so filtering
            # by a higher threshold afterwards equals decoding at that threshold
            res["sweep"] = {}
            for th in (float(s) for s in args.sweep.split(",")):
                sub = [dict(r, darts=r["darts"][r["conf"] >= th]) for r in recs]
                s = evaluate_outputs(sub)
                res["sweep"][th] = {k: s[k] for k in ("per_dart_acc", "per_dart_ci95", "visit_acc", "pcs", "missed_darts", "wrong_segment_darts", "extra_darts")}
        if times:
            res["cpu_ms_median"] = float(np.median(times))
            res["cpu_ms_p90"] = float(np.percentile(times, 90))
        res["names"] = [f"{ds.df.img_folder[f['i']]}/{ds.df.img_name[f['i']]}" for f in res["failures"]]
        results[dset] = res
        print(dset, {k: v for k, v in res.items() if k not in ("failures", "names")}, flush=True)
    k = sum(r["per_dart_correct"] for r in results.values())
    n = sum(r["darts"] for r in results.values())
    results["pooled"] = {"darts": n, "per_dart_acc": k / max(1, n), "per_dart_ci95": wilson(k, n)}
    print("pooled", results["pooled"], flush=True)
    if args.out:
        with open(args.out, "w") as f:
            json.dump(results, f, indent=1)


if __name__ == "__main__":
    main()
