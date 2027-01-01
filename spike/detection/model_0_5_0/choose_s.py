"""Chooses the round of model 0.5.0. The rules were fixed before the training. An extra dart counts twice.

usage: choose_s.py list <run>                        the 8 rounds to measure, from log.txt
       choose_s.py <run> <pairs> <pairs of 0.4.0>    chooses one of them, from <run>/choose and from what measure_pairs.py wrote:
                                                     <pairs>/ep??.json and <pairs of 0.4.0>/040.json
       choose_s.py test                              only the rules, on made-up figures
"""
import glob, json, os, re, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__)).replace("\\", "/")
sys.path[:0] = [HERE, HERE + "/../made_up"]; import compare_pairs as c
from choose_steady import BASE, rounds as from_log
DARTS = 478  # in the set `choose`
SETS = {"choose": .01, "real1-choose": .01, "side-choose": .01, "grey-choose": 114 / 960}  # the part of the boards that a round may lose


def judge(rounds, old):
    """{round: {"sets": {set: (right, false, dropped out, found, wrong wires, boards)}, "missed", "false"}}, the pairs of 0.4.0 -> text, the round or None."""
    say, ok = [], []
    for r in sorted(rounds):
        x = rounds[r]; no = []
        for s, most in SETS.items():
            _, _, _, found, wrong, boards = x["sets"][s]; lost = boards - found + wrong
            if lost > most * boards + 1e-6: no.append(f"loses {lost} of {boards} boards on {s}")
        if x["missed"] > old["missed"]: no.append("misses more close darts than 0.4.0")
        if x["false"] > old["false"]: no.append("more false points on the pairs than 0.4.0")
        right, false, out = (sum(v[i] for v in x["sets"].values()) for i in range(3)); score = right - 2 * false - out
        say.append(f"round {r}: right {right}, extra {false}, dropped out {out}, with an extra dart counted twice {score}; close darts missed {x['missed']:.1f}, false points there {x['false']:.1f}: {'; '.join(no) if no else 'in'}")
        if not no: ok.append((score, -r))
    return say, -max(ok)[1] if ok else None


def eight(lines, darts=DARTS):
    """The 8 rounds that are worth measuring: of those that lose at most 1 point on DeepDarts, the most right minus twice the false ones on `choose`."""
    one = from_log(lines, darts); false = {int(m[1]): int(m[2]) for m in (re.match(r"EPOCH (\d+) .* made: .*extra (\d+)", l) for l in lines) if m}; assert set(one) == set(false)
    fit = [r for r in one if one[r][0] >= BASE - .01] or [max(one, key=lambda r: one[r][0])]
    return sorted(fit, key=lambda r: (-(one[r][1] - false[r]), r))[:8]


def pairs(folder, name, kind="made"):
    q = [p for p in json.load(open(f"{folder}/{name}.json"))["pairs"] if p["kind"] == kind]; k = np.array([c.counts(p) for p in q]); return {"missed": c.rate(k), "false": c.rate(k, 3, 4), "n": len(q)}


def of_the_sets(run, r):
    out = {}
    for s in SETS:
        g = f"{run}/choose/ep{r:02d}" + ("" if s == "choose" else "." + s); a, t = json.load(open(g + ".steady.json")), json.load(open(g + ".turned.json")); out[s] = (a["all"]["right"], a["all"]["false"], a["steady"]["drop_out"], t["found"], t["wrong"], t["boards"])
    return out


def test():
    s = lambda right, false, out=30, lost=0, grey=100: {k: (right // 4, false // 4, out // 4, (1000 if k != "grey-choose" else 960) - (grey if k == "grey-choose" else lost), 0, 1000 if k != "grey-choose" else 960) for k in SETS}
    x = lambda sets, missed=50., false=40.: {"sets": sets, "missed": missed, "false": false}; old = {"missed": 61.3, "false": 44.5}; best = lambda **k: judge({int(a[1:]): b for a, b in k.items()}, old)[1]
    assert best(r1=x(s(400, 40)), r2=x(s(420, 56))) == 1, "an extra dart counts twice"
    assert best(r1=x(s(400, 40)), r2=x(s(480, 40), missed=61.4)) == 1 and best(r1=x(s(400, 40)), r2=x(s(480, 40), false=44.6)) == 1, "the pairs"
    assert best(r1=x(s(400, 40)), r2=x(s(480, 40, lost=11))) == 1 and best(r1=x(s(480, 40, lost=10))) == 1, "1% of the boards"
    assert best(r1=x(s(480, 40, grey=115))) is None and best(r1=x(s(480, 40, grey=114))) == 1, "none when all are out"
    line = "EPOCH {} loss 0/0 time 1s d1: dart {} visit 0 pcs 0 cal 1px extra 9 d2: dart {} visit 0 pcs 0 cal 1px extra 1 made: dart {} visit 0 pcs 0 cal 1px extra {}"
    assert eight([line.format(0, .95, .95, .80, 10), line.format(1, .95, .95, .83, 30), line.format(2, .80, .80, .99, 0)], 100) == [0, 1], "80 right and 10 extra goes before 83 and 30; round 2 lost DeepDarts"
    assert eight([line.format(0, .95, .95, .80, 10), line.format(1, .95, .95, .86, 12)], 100) == [1, 0], "more right and hardly more extra"
    assert len(eight([line.format(r, .95, .95, .80, r) for r in range(20)], 100)) == 8 and eight([line.format(r, .95, .95, .80, r) for r in range(20)], 100)[0] == 0
    print("the rules are right")


def main():
    if sys.argv[1] == "test": return test()
    if sys.argv[1] == "list": print("rounds to measure:", " ".join(f"ep{r:02d}.pt" for r in eight(open(sys.argv[2] + "/log.txt").read().splitlines()))); return
    run, mine, main_ = sys.argv[1:4]; rr = sorted(int(re.search(r"ep(\d+)\.json", f)[1]) for f in glob.glob(mine + "/ep*.json")); old = pairs(main_, "040"); R = {r: {"sets": of_the_sets(run, r), **pairs(mine, f"ep{r}")} for r in rr}
    if len(rr) != 8 or any(x["n"] != old["n"] for x in R.values()): sys.exit(f"not everything is measured: {len(rr)} rounds")
    say, best = judge(R, old); print("\n".join(say)); print(f"0.4.0 on the pairs: missed {old['missed']:.1f}, false points {old['false']:.1f}")
    D = lambda f, n: [p for p in json.load(open(f"{f}/{n}.json"))["pairs"] if p["kind"] == "deepdarts"]; lost = lambda q: sum(p["plain"][0] >= c.SEEN > p["plain"][1] for p in q)
    print("18 DeepDarts cases, first dart lost in one straight look:", ", ".join(f"{n} {lost(q)}" for n, q in [("0.4.0", D(main_, "040"))] + [(f"round {r}", D(mine, f"ep{r}")) for r in rr]))
    print("NONE CHOSEN" if best is None else f"8 rounds measured; chosen: round {best}"); sys.exit(3 if best is None else 0)


if __name__ == "__main__":
    main()
