"""Picks the training round by the rule in the plan: the best on the made-up check pictures, among the rounds that lose at
most 1 point on the DeepDarts validation photos compared with model 0.1.0. usage: choose.py <run folder> [darts]
With the number of darts in the check pictures, a false dart costs as much as a missed one."""
import re, shutil, sys
run, darts = sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 0
N = {"d1": 1961, "d2": 157}  # darts in the validation photos
BASE = (0.9341 * N["d1"] + 0.9108 * N["d2"]) / sum(N.values())
rows = {}
for line in open(run + "/log.txt"):
    e = int(re.match(r"EPOCH (\d+)", line).group(1)); v = {k: (float(a), int(x)) for k, a, x in re.findall(r"(\w+): dart ([\d.]+) .*?extra (\d+)", line)}
    rows[e] = ((v["d1"][0] * N["d1"] + v["d2"][0] * N["d2"]) / sum(N.values()), v["made"][0], v["made"][1])
for e, (d, m, x) in rows.items(): print(f"round {e}: DeepDarts val {d:.4f}, made-up {m:.4f}, false {x}")
ok = [e for e, r in rows.items() if r[0] >= BASE - 0.01] or [max(rows, key=lambda e: rows[e][0])]
best = max(ok, key=lambda e: rows[e][1] - (rows[e][2] / darts if darts else 0))
print(f"0.1.0 has {BASE:.4f} on DeepDarts val; {len(ok)} rounds stay within 1 point; chosen: round {best}")
shutil.copy(f"{run}/ep{best:02d}.pt", run + "/chosen.pt")
