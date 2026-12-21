"""Self-supervised pretraining: masked image reconstruction on DeepDarts training photos.

Random 32x32 patches of each (augmented) training photo are blanked out, and the network
(backbone + feature pyramid, the same DartNet used for detection) learns to reconstruct them
at stride 4. Only the train splits are used, and no labels: val and test photos are never
seen. Pass the result to train.py with --init_ssl.

This replaces the ImageNet head start without ImageNet's terms: all data is DeepDarts (CC BY 4.0).
"""
import argparse
import math
import os
import time

import cv2
import numpy as np
import torch
import torch.nn.functional as F
from torch.utils.data import ConcatDataset, DataLoader, RandomSampler

from dataset import DartsDataset, load_split
from model import DartNet

PATCH = 32  # input pixels per masked patch (8x8 cells of the stride-4 output)


def worker_init(_):
    cv2.setNumThreads(1)
    torch.set_num_threads(1)


def random_mask(b, grid, ratio, device):
    """(b, 1, grid, grid) float mask, 1 = hidden; exactly round(ratio * grid^2) patches per image."""
    n = grid * grid
    k = int(round(ratio * n))
    idx = torch.rand(b, n, device=device).argsort(dim=1)[:, :k]
    m = torch.zeros(b, n, device=device)
    m.scatter_(1, idx, 1.0)
    return m.view(b, 1, grid, grid)


def patch_normalise(t, cells):
    """Normalise each (cells x cells) patch of t (b, c, h, w) to zero mean and unit variance."""
    b, c, h, w = t.shape
    p = t.view(b, c, h // cells, cells, w // cells, cells)
    mu = p.mean(dim=(3, 5), keepdim=True)
    sd = p.var(dim=(3, 5), keepdim=True).add(1e-6).sqrt()
    return ((p - mu) / sd).view(b, c, h, w)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--labels", default="../../../knurl-work/data/labels.pkl", help="only used for the split's file list")
    ap.add_argument("--images", default="../../../knurl-work/data/cropped_images/800")
    ap.add_argument("--out", required=True)
    ap.add_argument("--size", type=int, default=512)
    ap.add_argument("--epochs", type=int, default=20)
    ap.add_argument("--epoch_size", type=int, default=6000)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--lr", type=float, default=2e-3)
    ap.add_argument("--mask_ratio", type=float, default=0.6)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--amp", action="store_true")
    ap.add_argument("--max_steps", type=int, default=0)
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    torch.set_num_threads(args.threads)
    torch.manual_seed(0)
    dev = torch.device(args.device)

    parts = [DartsDataset(load_split(args.labels, s, "train"), args.images, args.size, train=True, seed=10 + j)
             for j, s in enumerate(("d1", "d2"))]
    ds = ConcatDataset(parts)
    loader = DataLoader(ds, batch_size=args.batch, sampler=RandomSampler(ds, num_samples=args.epoch_size),
                        num_workers=args.workers, drop_last=True, persistent_workers=True, worker_init_fn=worker_init)
    net = DartNet(num_classes=3, pretrained=False)
    torch.nn.init.zeros_(net.heat.bias)
    net = net.to(dev).to(memory_format=torch.channels_last)
    opt = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=0.05)
    total = args.epochs * len(loader)
    warm = max(1, min(500, total // 20))
    sched = torch.optim.lr_scheduler.LambdaLR(
        opt, lambda s: min(1.0, (s + 1) / warm) * 0.5 * (1 + math.cos(math.pi * min(1.0, s / total))))
    grid, cells = args.size // PATCH, PATCH // 4
    fill = torch.tensor([0.485, 0.456, 0.406], device=dev).view(1, 3, 1, 1)
    print(f"photos={len(ds)} steps/epoch={len(loader)}", flush=True)
    step = 0
    for epoch in range(args.epochs):
        net.train()
        t0, agg = time.time(), 0.0
        for i, (img, _) in enumerate(loader):
            img = img.to(dev, non_blocking=True)
            m = random_mask(img.shape[0], grid, args.mask_ratio, dev)
            m_in = F.interpolate(m, scale_factor=PATCH, mode="nearest")
            x = (img * (1 - m_in) + fill * m_in).contiguous(memory_format=torch.channels_last)
            with torch.autocast(args.device, dtype=torch.bfloat16, enabled=args.amp):
                pred, _ = net(x)
            target = patch_normalise(F.avg_pool2d(img, 4), cells)
            m_out = F.interpolate(m, scale_factor=cells, mode="nearest")
            loss = (((pred.float() - target) ** 2) * m_out).sum() / (m_out.sum() * 3).clamp(min=1)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            sched.step()
            step += 1
            agg += loss.item()
            if i % 50 == 0:
                print(f"ep {epoch} it {i}/{len(loader)} loss {loss.item():.4f} lr {sched.get_last_lr()[0]:.2e} "
                      f"{(i + 1) * args.batch / max(time.time() - t0, 1e-6):.1f} img/s", flush=True)
            if args.max_steps and step >= args.max_steps:
                print(f"pilot done: {step} steps, loss {loss.item():.4f}", flush=True)
                return
        line = f"EPOCH {epoch} loss {agg / len(loader):.4f} time {time.time() - t0:.0f}s"
        print(line, flush=True)
        with open(os.path.join(args.out, "log.txt"), "a") as f:
            f.write(line + "\n")
        torch.save({"model": {k: v.cpu() for k, v in net.state_dict().items()}, "epoch": epoch, "ssl": "masked-reconstruction"},
                   os.path.join(args.out, "ssl.pt"))


if __name__ == "__main__":
    main()
