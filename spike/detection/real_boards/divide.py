"""Divides the pictures of a set of make.py by board: to train with, to choose the round with, and boards that stay out.

usage: divide.py <set> <name to train with> <name to choose with> --choose board,board --out board,board

Writes two label files beside <set>.pkl. The pictures stay where they are. A board is known by its name in
<KNURL_REAL>/<set>/scenes.json.
"""
import argparse, collections, json, os, sys
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
WORK = os.path.join(HERE, "../../../../knurl-work")
REAL, MADE = (os.environ.get(k, os.path.join(WORK, d)).replace("\\", "/") + "/" for k, d in (("KNURL_REAL", "real"), ("KNURL_MADE_UP", "synth")))


def divide(labels, scenes, choose, out):
    """The labels to train with and to choose with, and how many pictures each board has."""
    board = {s["name"]: s["board"] for s in scenes}
    at = labels.img_name.map(lambda n: board[n.rsplit(".", 1)[0]])
    unknown = sorted((set(choose) | set(out)) - set(at))
    if unknown or set(choose) & set(out): raise ValueError(f"not in this set, or in both lists: {unknown or sorted(set(choose) & set(out))}")
    return labels[~at.isin([*choose, *out])].reset_index(drop=True), labels[at.isin(choose)].reset_index(drop=True), collections.Counter(at)


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("set"); ap.add_argument("train"); ap.add_argument("check"); ap.add_argument("--choose", required=True); ap.add_argument("--out", required=True); a = ap.parse_args()
    if a.set in (a.train, a.check): sys.exit("the new names have to differ from the set")
    names = lambda v: [x for x in v.split(",") if x]
    train, check, n = divide(pd.read_pickle(f"{MADE}{a.set}.pkl"), json.load(open(f"{REAL}{a.set}/scenes.json", encoding="utf8")), names(a.choose), names(a.out))
    for name, part, boards in ((a.train, train, [b for b in n if b not in names(a.choose) + names(a.out)]), (a.check, check, names(a.choose))):
        part.to_pickle(f"{MADE}{name}.pkl"); print(f"{name}: {len(part)} pictures, {sum(len(x) - 4 for x in part.xy)} darts, {len(boards)} boards")
    print("left out:", ", ".join(f"{b} {n[b]}" for b in names(a.out)))


if __name__ == "__main__":
    main()
