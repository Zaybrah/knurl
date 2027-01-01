"""Train the dart keypoint detector on DeepDarts (D1 + D2 train splits)."""
import argparse
import glob
import math
import os
import time

import cv2
import numpy as np
import pandas as pd
import torch
from torch.utils.data import ConcatDataset, DataLoader, RandomSampler, Sampler

from dataset import DartsDataset, ThreadLoader, load_split
from evaluate import evaluate_outputs, run_model
from model import DartNet, focal_loss, offset_loss


def worker_init(_):
    cv2.setNumThreads(1)
    torch.set_num_threads(1)


class MixSampler(Sampler):
    """A fixed share of every epoch comes from the end of the dataset (the made-up pictures), however many there are.
    `boards`: (number, share) of a third part behind those, the made-up darts in photos of real boards."""

    def __init__(self, n_real, n_made, share, size, generator=None, boards=(0, 0.0)):
        self.n_real, self.n_made, self.size, self.generator = n_real, n_made, size, generator
        self.k = min(round(size * share), n_made)
        self.n_boards, self.b = boards[0], min(round(size * boards[1]), boards[0])
        if size - self.k - self.b > n_real:
            raise ValueError(f"{size - self.k - self.b} real pictures needed for an epoch, only {n_real} there")

    def __len__(self):
        return self.size

    def __iter__(self):
        real = torch.randperm(self.n_real, generator=self.generator)[:self.size - self.k - self.b]
        made = torch.randperm(self.n_made, generator=self.generator)[:self.k] + self.n_real
        both = torch.cat([real, made])
        if self.b:
            both = torch.cat([both, torch.randperm(self.n_boards, generator=self.generator)[:self.b] + self.n_real + self.n_made])
        return iter(both[torch.randperm(len(both), generator=self.generator)].tolist())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--labels", default="../../../knurl-work/data/labels.pkl")
    ap.add_argument("--images", default="../../../knurl-work/data/cropped_images/800")
    ap.add_argument("--out", default="../../../knurl-work/runs/run1")
    ap.add_argument("--size", type=int, default=512)
    ap.add_argument("--epochs", type=int, default=30)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--lr", type=float, default=2e-3)
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--grad_checkpoint", action="store_true",
                    help="recompute activations in the backward pass: less memory, slower, same gradients")
    ap.add_argument("--thread_loader", action="store_true",
                    help="load with threads instead of worker processes (much less memory on Windows)")
    ap.add_argument("--d2_repeat", type=int, default=4)
    ap.add_argument("--max_steps", type=int, default=0, help="stop early (pilot runs)")
    ap.add_argument("--resume", default=None)
    ap.add_argument("--save_every", type=int, default=0,
                    help="also checkpoint every N steps within an epoch (needs --thread_loader)")
    ap.add_argument("--init", default=None, help="start from these weights (fine-tuning)")
    ap.add_argument("--init_ssl", default=None, help="start from pretrain.py weights (all but the output heads)")
    ap.add_argument("--device", default="cpu", help="cpu, xpu (Intel GPU) or cuda")
    ap.add_argument("--from_scratch", action="store_true",
                    help="random initialisation instead of torchvision's ImageNet weights (whose terms derive from ImageNet's)")
    ap.add_argument("--amp", action="store_true", help="bfloat16 autocast (xpu or cuda)")
    ap.add_argument("--made", default=None, help="folder with made-up pictures")
    ap.add_argument("--made_share", type=float, default=0.45)
    ap.add_argument("--made_sets", default="train", help="comma-separated sets in that folder to train on")
    ap.add_argument("--made_check", default="check", help="the set to choose the epoch with")
    ap.add_argument("--fixed_share", action="store_true", help="exactly --made_share of every epoch is made up (needs --epoch_size)")
    ap.add_argument("--turned", action="store_true", help="turn 4 in 10 pictures further than 10 degrees: up to 45, and some to any angle")
    ap.add_argument("--turned_most", type=int, default=180, help="with --turned: how far at most; 45 or less leaves out the pictures at any angle")
    ap.add_argument("--straight_sets", default="", help="with --turned: sets whose boards still turn at most 10 degrees, because their numbers can't be read")
    ap.add_argument("--board_sets", default="", help="comma-separated sets of real_boards/make.py to train on as well")
    ap.add_argument("--board_share", type=float, default=0.15, help="their share of every epoch (needs --fixed_share)")
    ap.add_argument("--upright_boards", action="store_true", help="put the boards of --board_sets upright first: some hang turned in their photo")
    ap.add_argument("--weigh_darts", type=float, default=0,
                    help="how many times a false tip on a flight corner or barrel of a made-up picture counts; 0: as anywhere (needs made_up/on_darts.py)")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--epoch_size", type=int, default=0, help="samples per epoch (default: whole train set)")
    args = ap.parse_args()
    if args.save_every and not args.thread_loader:
        ap.error("--save_every needs --thread_loader")
    if args.fixed_share and not (args.made and args.epoch_size):
        ap.error("--fixed_share needs --made and --epoch_size")
    if args.board_sets and not args.fixed_share:
        ap.error("--board_sets needs --fixed_share")
    if args.upright_boards and not args.board_sets:
        ap.error("--upright_boards needs --board_sets")
    if args.board_sets and args.weigh_darts:
        ap.error("--weigh_darts doesn't know the places on the darts of --board_sets")
    if args.weigh_darts and not args.made:
        ap.error("--weigh_darts needs --made")
    os.makedirs(args.out, exist_ok=True)
    torch.set_num_threads(args.threads)
    torch.manual_seed(args.seed)

    d1 = DartsDataset(load_split(args.labels, "d1", "train"), args.images, args.size, train=True)
    d2 = DartsDataset(load_split(args.labels, "d2", "train"), args.images, args.size, train=True, seed=1)
    # separate copies with their own seeds, so each repeat of D2 gets different augmentation
    d2s = [DartsDataset(d2.df, args.images, args.size, train=True, seed=1 + k) for k in range(args.d2_repeat)]
    val = {k: DartsDataset(load_split(args.labels, k, "val"), args.images, args.size) for k in ("d1", "d2")}
    parts = [d1] + d2s
    if args.made:
        tiles = [cv2.cvtColor(cv2.imread(p, cv2.IMREAD_UNCHANGED), cv2.COLOR_BGRA2RGBA) for p in sorted(glob.glob(args.made + "/tiles/*.png"))]
        for p in parts:
            p.tiles = tiles
        made = pd.concat([pd.read_pickle(f"{args.made}/{s}.pkl") for s in args.made_sets.split(",")], ignore_index=True)
        n_real = sum(map(len, parts))
        # Never more made-up pictures than real ones.
        times = max(1, round(args.made_share / (1 - args.made_share) * sum(map(len, parts)) / len(made)))
        parts += [DartsDataset(made, args.made + "/images", args.size, train=True, seed=100 + k) for k in range(times)]
        val["made"] = DartsDataset(pd.read_pickle(f"{args.made}/{args.made_check}.pkl"), args.made + "/images", args.size)
        print(f"made-up {len(made)} x {times} of {sum(map(len, parts))}, tiles {len(tiles)}", flush=True)
    if args.weigh_darts:
        places = {f"{s}/{name}": at for s in args.made_sets.split(",") for name, at in pd.read_pickle(f"{args.made}/{s}.places.pkl").items()}
        lacking = sum(f"{r.img_folder}/{r.img_name}" not in places for r in made.itertuples())
        if lacking:
            ap.error(f"{lacking} made-up pictures without places: run made_up/on_darts.py again")
        for p in parts:
            p.places = places
        print(f"a false tip at {sum(map(len, places.values()))} places on made-up darts counts {args.weigh_darts:g} times", flush=True)
    n_boards = 0
    if args.board_sets:
        boards = pd.concat([pd.read_pickle(f"{args.made}/{s}.pkl") for s in args.board_sets.split(",")], ignore_index=True)
        lacking = [f"{r.img_folder}/{r.img_name}" for r in boards.itertuples() if not os.path.exists(f"{args.made}/images/{r.img_folder}/{r.img_name}")]
        if lacking:
            ap.error(f"{len(lacking)} pictures of --board_sets aren't there, such as {lacking[0]}")
        parts.append(DartsDataset(boards, args.made + "/images", args.size, train=True, seed=500))
        parts[-1].upright = args.upright_boards
        n_boards = len(boards)
        print(f"real boards {n_boards}, {args.board_share:.0%} of every epoch{', put upright first' if args.upright_boards else ''}", flush=True)
    for p in parts:
        p.turned, p.most, p.straight = args.turned, args.turned_most, tuple(x for x in args.straight_sets.split(",") if x)
    print("turned:", ("6 in 10 up to 10 degrees, 3 up to 45, 1 any angle" if args.turned_most > 45 else f"6 in 10 up to 10 degrees, 4 up to {args.turned_most}") + (f"; at most 10: {args.straight_sets}" if args.straight_sets else "") if args.turned else "up to 10 degrees", flush=True)
    train_ds = ConcatDataset(parts)
    gen = torch.Generator() if args.save_every else None
    if args.fixed_share:
        sampler = MixSampler(n_real, len(train_ds) - n_real - n_boards, args.made_share, args.epoch_size, gen, (n_boards, args.board_share if n_boards else 0.0))
    else:
        sampler = RandomSampler(train_ds, replacement=False, num_samples=args.epoch_size or len(train_ds), generator=gen)
    if args.thread_loader:
        cv2.setNumThreads(1)
        loader = ThreadLoader(train_ds, args.batch, sampler, args.workers)
    else:
        loader = DataLoader(train_ds, batch_size=args.batch, sampler=sampler, num_workers=args.workers,
                            drop_last=True, persistent_workers=True, worker_init_fn=worker_init)
    dev = torch.device(args.device)

    net = DartNet(pretrained=args.init is None and args.resume is None and args.init_ssl is None and not args.from_scratch)
    net.grad_checkpoint = args.grad_checkpoint
    if args.init_ssl:
        ssl = {k: v for k, v in torch.load(args.init_ssl, map_location="cpu")["model"].items()
               if not k.startswith(("heat.", "off."))}
        missing, unexpected = net.load_state_dict(ssl, strict=False)
        assert not unexpected and all(k.startswith(("heat.", "off.")) for k in missing), (missing, unexpected)
    if args.init:
        net.load_state_dict(torch.load(args.init, map_location="cpu")["model"])
    net = net.to(dev).to(memory_format=torch.channels_last)
    opt = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=1e-4)
    total = args.epochs * len(loader)
    warm = max(1, min(500, total // 20))
    sched = torch.optim.lr_scheduler.LambdaLR(
        opt, lambda s: min(1.0, (s + 1) / warm) * 0.5 * (1 + math.cos(math.pi * min(1.0, s / total))))
    start, best, it0, agg0, sec0 = 0, -1.0, 0, [0.0, 0.0], 0.0
    if args.resume:
        ck = torch.load(args.resume, map_location="cpu")
        net.load_state_dict(ck["model"])
        net.to(dev)
        opt.load_state_dict(ck["opt"])
        sched.load_state_dict(ck["sched"])
        start, best = ck["epoch"] + 1, ck.get("best", -1.0)
        it0, agg0, sec0 = ck.get("it", 0), ck.get("agg", agg0), ck.get("sec", 0.0)
        if it0 and not args.save_every:
            ap.error(f"{args.resume} was saved {it0} steps into an epoch; resume it with --thread_loader --save_every N")
        torch.manual_seed(args.seed * 10000019 + start * 100000 + it0)  # otherwise a resumed run replays the samples and augmentation of epoch 0

    print(f"train images/epoch={len(train_ds)} steps/epoch={len(loader)}", flush=True)
    step = start * len(loader) + it0

    def save_last(epoch, **partial):
        ck = {"model": {k: v.cpu() for k, v in net.state_dict().items()}, "opt": opt.state_dict(), "sched": sched.state_dict(),
              "epoch": epoch, "best": best, "size": args.size, **partial}
        # write-then-rename so a kill mid-save cannot leave a corrupt checkpoint to resume from
        torch.save(ck, os.path.join(args.out, "last.pt.tmp"))
        os.replace(os.path.join(args.out, "last.pt.tmp"), os.path.join(args.out, "last.pt"))

    for epoch in range(start, args.epochs):
        net.train()
        t0 = time.time() - sec0
        agg = np.array(agg0)
        if args.save_every:
            gen.manual_seed(args.seed * 1000 + epoch)  # a mid-epoch resume must rebuild this epoch's order
            loader.skip = it0
        for i, (img, tgt) in enumerate(loader, start=it0):
            img = img.to(dev, non_blocking=True).contiguous(memory_format=torch.channels_last)
            tgt = {k: v.to(dev, non_blocking=True) for k, v in tgt.items()}
            with torch.autocast(args.device, dtype=torch.bfloat16, enabled=args.amp):
                heat, off = net(img)
            lh = focal_loss(heat.float(), tgt["heat"], tgt.get("on_darts"), args.weigh_darts)
            lo = offset_loss(off.float(), tgt["ind"], tgt["off"], tgt["mask"])
            loss = lh + lo
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            sched.step()
            step += 1
            agg += [lh.item(), lo.item()]
            if i % 50 == 0:
                el = time.time() - t0
                print(f"ep {epoch} it {i}/{len(loader)} heat {lh.item():.3f} off {lo.item():.3f} "
                      f"lr {sched.get_last_lr()[0]:.2e} {(i + 1) * args.batch / max(el, 1e-6):.1f} img/s", flush=True)
            if args.save_every and (i + 1) % args.save_every == 0 and i + 1 < len(loader):
                save_last(epoch - 1, it=i + 1, agg=agg.tolist(), sec=time.time() - t0)
            if args.max_steps and step >= args.max_steps:
                print(f"pilot done: {step} steps in {time.time() - t0:.0f}s", flush=True)
                return
        it0, agg0, sec0 = 0, [0.0, 0.0], 0.0
        net.eval()
        res = {k: evaluate_outputs(run_model(net, v, device=dev, workers=0)) for k, v in val.items()}
        metric = 0.5 * (res["d1"]["per_dart_acc"] + res["d2"]["per_dart_acc"])
        line = (f"EPOCH {epoch} loss {agg[0] / len(loader):.4f}/{agg[1] / len(loader):.4f} "
                f"time {time.time() - t0:.0f}s " + " ".join(
                    f"{k}: dart {r['per_dart_acc']:.4f} visit {r['visit_acc']:.4f} pcs {r['pcs']:.4f} "
                    f"cal {r['cal_err_px']:.2f}px extra {r['extra_darts']}" for k, r in res.items()))
        print(line, flush=True)
        with open(os.path.join(args.out, "log.txt"), "a") as f:
            f.write(line + "\n")
        torch.save({"model": {k: v.cpu() for k, v in net.state_dict().items()}, "size": args.size, "epoch": epoch},
                   os.path.join(args.out, f"ep{epoch:02d}.pt"))
        if metric > best:
            best = metric
            torch.save({"model": {k: v.cpu() for k, v in net.state_dict().items()}, "size": args.size, "epoch": epoch, "val": metric},
                       os.path.join(args.out, "best.pt.tmp"))
            os.replace(os.path.join(args.out, "best.pt.tmp"), os.path.join(args.out, "best.pt"))
        save_last(epoch)


if __name__ == "__main__":
    main()
