"""Picks the training round like choose.py, but also by darts that drop out of sight and by boards that are turned.

usage: choose_steady.py <run folder> <darts in the check pictures> [--set choose] [--turns=-30,-15,15,30] [--best 8] [--threads 6] [--each] [--most set=0.12,set=0.05]
--set can be more than one, comma-separated: then their figures are added up. log.txt has to be of the first one.
--list only says which rounds would be measured, for choosing on another PC.

1. Of the rounds that lose at most 1 point on the DeepDarts validation photos, the 8 best by right minus false.
2. Of those, no round with more than 1% of the boards on the wrong wires or not found, turned 15 and 30 degrees to both
   sides, or as --turns says. When all have more, only the one with the fewest.
   --each: that goes for every set by itself, so a set that a round loses can't hide behind the others. --most set=0.12
   gives one set another limit than 1%: for hard boards, what the model that is there now loses. When every round loses
   too many, --each names none, and ends with code 3.
3. The most darts right, minus false, minus dropped out. Can be stopped and started again: what was measured stays.
"""
import argparse, json, os, re, shutil, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
N = {"d1": 1961, "d2": 157}  # darts in the validation photos
BASE = (0.9341 * N["d1"] + 0.9108 * N["d2"]) / sum(N.values())  # model 0.1.0


def rounds(lines, darts):
    """{round: (DeepDarts val, right minus false in darts)} from log.txt."""
    out = {}
    for line in lines:
        m = re.match(r"EPOCH (\d+)", line)
        if not m: continue
        v = {k: (float(a), int(x)) for k, a, x in re.findall(r"(\w+): dart ([\d.]+) .*?extra (\d+)", line)}
        out[int(m[1])] = ((v["d1"][0] * N["d1"] + v["d2"][0] * N["d2"]) / sum(N.values()), v["made"][0] * darts - v["made"][1])
    return out


def shortlist(rows, best):
    ok = [e for e, r in rows.items() if r[0] >= BASE - 0.01] or [max(rows, key=lambda e: rows[e][0])]
    return sorted(ok, key=lambda e: (-rows[e][1], e))[:best]


def choose(found, each=None, most=None):
    """found: {round: (right, false, dropped out, boards found when turned, of those on the wrong wires, boards looked at)}
    each: {round: the same figures for every set}, when no set may lose more than its part of `most`, or 1%."""
    lost = lambda v: (v[4] + v[5] - v[3]) / max(1, v[5]); share = {e: max(lost(x) / m * .01 for x, m in zip(each[e], most or [.01] * len(each[e]))) if each else lost(v) for e, v in found.items()}; ok = [e for e in found if share[e] <= .01] or ([] if each else [min(found, key=lambda e: (share[e], e))])
    if not ok: return None
    return max(ok, key=lambda e: (found[e][0] - found[e][1] - found[e][2], -e))


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("run"); ap.add_argument("darts", type=int); ap.add_argument("--set", default="choose"); ap.add_argument("--turns", default="-30,-15,15,30"); ap.add_argument("--best", type=int, default=8); ap.add_argument("--threads", type=int, default=6); ap.add_argument("--list", action="store_true"); ap.add_argument("--each", action="store_true"); ap.add_argument("--most", default=""); a = ap.parse_args(); most = {k: float(v) for k, v in (x.split("=") for x in a.most.split(",") if x)}
    rows = rounds(open(a.run + "/log.txt"), a.darts); short = shortlist(rows, a.best)
    if a.list: print("rounds to measure:", " ".join(f"ep{e:02d}.pt" for e in short)); return
    found, sets = {}, {}; os.makedirs(a.run + "/choose", exist_ok=True)
    for e, (d, m) in rows.items(): print(f"round {e}: DeepDarts val {d:.4f}, right minus false {m:.0f}")

    def do(out, *cmd):
        if os.path.exists(out): return
        p = subprocess.run([sys.executable, *cmd], capture_output=True, text=True)
        if p.returncode: sys.exit(f"{cmd[0]}: {(p.stdout + p.stderr)[-800:]}")

    for e in short:
        f = f"{a.run}/choose/ep{e:02d}"; do(f + ".onnx", HERE + "/../export_onnx.py", "--ckpt", f"{a.run}/ep{e:02d}.pt", "--out", f + ".onnx")
        each = []
        for k in a.set.split(","):
            # The first set keeps the names it always had, so what was measured before stays.
            g = f if k == a.set.split(",")[0] else f"{f}.{k}"
            do(g + ".steady.json", HERE + "/steady.py", k, f + ".onnx", "--pictures", "1000", "--threads", str(a.threads), "--out", g + ".steady.json"); do(g + ".turned.json", HERE + "/turned.py", k, f + ".onnx", "--turns=" + a.turns, "--threads", str(a.threads), "--out", g + ".turned.json")
            s, t = json.load(open(g + ".steady.json")), json.load(open(g + ".turned.json")); each.append((s["all"]["right"], s["all"]["false"], s["steady"]["drop_out"], t["found"], t["wrong"], t["boards"]))
        sets[e] = each; found[e] = tuple(map(sum, zip(*each))); r, x, o, n, w, b = found[e]
        print(f"round {e}: right {r}, false {x}, dropped out {o}, together {r - x - o}; turned: {n} of {b} found, {w} on the wrong wires" + (f"; per set {each}" if len(each) > 1 else ""), flush=True)
    best = choose(found, sets if a.each else None, [most.get(k, .01) for k in a.set.split(",")])
    if best is None: print(f"{len(short)} rounds measured; NONE chosen: every round loses too many boards"); sys.exit(3)
    shutil.copy(f"{a.run}/ep{best:02d}.pt", a.run + "/chosen.pt"); print(f"{len(short)} rounds measured; chosen: round {best}")


if __name__ == "__main__":
    main()
