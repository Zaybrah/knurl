"""Evaluate a checkpoint on DeepDarts splits: per-dart and per-visit accuracy."""
import argparse
import json
import time

import numpy as np
import torch
from scipy.optimize import linear_sum_assignment

from board import decode, score_image_points
from dataset import DartsDataset, load_split
from model import DartNet, DartNetExport


def labels_for(cal, darts):
    try:
        return [s[0] for s in score_image_points(cal, darts)]
    except np.linalg.LinAlgError:
        return ["MISS"] * len(darts)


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


def evaluate_outputs(records):
    """records: list of dicts with gt_cal, gt_darts, cal, darts (image pixels)."""
    n_darts = correct = extra = 0
    visits_ok = pcs_ok = 0
    cal_err = []
    failures = []
    for i, r in enumerate(records):
        gt_lab = labels_for(r["gt_cal"], r["gt_darts"])
        pr_lab = labels_for(r["cal"], r["darts"])
        cal_err.append(np.linalg.norm(r["cal"] - r["gt_cal"], axis=1).mean())
        n_darts += len(gt_lab)
        matched = 0
        if len(gt_lab) and len(pr_lab):
            d = np.linalg.norm(r["gt_darts"][:, None] - r["darts"][None], axis=2)
            gi, pi = linear_sum_assignment(d)
            for g, p in zip(gi, pi):
                matched += 1
                if gt_lab[g] == pr_lab[p]:
                    correct += 1
        extra += max(0, len(pr_lab) - matched)
        ok = sorted(gt_lab) == sorted(pr_lab)
        visits_ok += ok
        pcs_ok += points_for(gt_lab) == points_for(pr_lab)
        if not ok:
            failures.append({"i": i, "gt": gt_lab, "pred": pr_lab})
    return {
        "images": len(records),
        "darts": n_darts,
        "per_dart_acc": correct / max(1, n_darts),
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


def run_onnx(path, ds, dart_thresh=0.3, stride=4, threads=4):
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
        cal, cal_conf, darts, conf = decode(peaks[0], off[0], stride, dart_thresh)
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
        if times:
            res["cpu_ms_median"] = float(np.median(times))
            res["cpu_ms_p90"] = float(np.percentile(times, 90))
        res["names"] = [f"{ds.df.img_folder[f['i']]}/{ds.df.img_name[f['i']]}" for f in res["failures"]]
        results[dset] = res
        print(dset, {k: v for k, v in res.items() if k not in ("failures", "names")}, flush=True)
    if args.out:
        with open(args.out, "w") as f:
            json.dump(results, f, indent=1)


if __name__ == "__main__":
    main()
