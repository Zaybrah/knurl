"""Before the training: what is in every set of run.json? Ends with an error when it has another set than these, pictures from another
folder, or a board that is kept for tests or for choosing the round. Writes how many pictures the log of the training has to say.
usage: guard_sets.py run.json <expect.json>, with KNURL_MADE_UP and KNURL_REAL."""
import collections, json, os, sys
import pandas as pd

M, R = (os.environ[k].replace("\\", "/") + "/" for k in ("KNURL_MADE_UP", "KNURL_REAL")); c = json.load(open(sys.argv[1], encoding="utf8"))
made, boards = c["Also"].split(",") + ["train3"], c["BoardSets"].split(","); times = collections.Counter(made)
OF_Q = {"train", "train2", "train3", "side1", "side2", "side3", "side4", "side5", "wside1", "wside2", "wside3", "wside4", "wside5", "grey1"}
TWENTY = {"home Blade 6", "wire numbers, clips at 12 and 18", "wire numbers, clips at 5 and 13", "wire numbers, torn surround", "Formula Sports", "red surround, Blade 6", "Vecta surround, Blade 6", "club 05, logo left", "club 05, logo right", "club 05, logo below",
          "old-brown", "nodor", "blade4-blue", "blue-orange", "jolly-tanners", "exeter", "golden-1", "railway-winmau", "wangies", "velp-1"}
SIX = {"eclipse-pro", "railway-unicorn", "la-salle", "kettle", "velp-7", "boddingtons"}


def stop(why): sys.exit("STOPPED: " + why)


if set(made) != OF_Q | {"pairs1", "pairs2"} or boards != ["real1-train", "real3", "pairsr"]: stop(f"other sets than agreed: {sorted(set(made))} {boards}")
pool = {}
for s in sorted(set(made)) + boards:
    d = pd.read_pickle(f"{M}{s}.pkl"); want = "real1" if s == "real1-train" else s
    if set(d.img_folder) != {want}: stop(f"{s} has pictures from {sorted(set(d.img_folder))}")
    gone = sum(not os.path.exists(f"{M}images/{want}/{n}") for n in d.img_name)
    if gone: stop(f"{gone} pictures of {s} aren't there")
    pool[s] = len(d)
for s, f, ok in (("real1-train", R + "real1/scenes.json", TWENTY), ("real3", R + "real3/scenes.json", SIX), ("pairsr", R + "pairsr/scenes.json", TWENTY | SIX)):
    of = {x["name"]: x["board"] for x in json.load(open(f))}; has = collections.Counter(of[n[:-4]] for n in pd.read_pickle(f"{M}{s}.pkl").img_name)
    if not set(has) <= ok: stop(f"{s} has boards that aren't on the list: {sorted(set(has) - ok)}")
    print(f"{s}: {pool[s]} pictures on {len(has)} boards, all on the list")
n = sum(pool[s] * k for s, k in times.items()); b = sum(pool[s] for s in boards); E = c["EpochSize"]; m, r = round(c["MadeShare"] * E), round(c["BoardShare"] * E); p = (pool["pairs1"] * times["pairs1"] + pool["pairs2"] * times["pairs2"]) / n
print(f"made-up {n}, real boards {b}; a round: DeepDarts {E - m - r}, made-up {m - m * p:.0f} and {m * p:.0f} with close pairs, real boards {r - r * pool['pairsr'] / b:.0f} and {r * pool['pairsr'] / b:.0f} with close pairs")
if not (3190 < m - m * p < 3260 and 395 < m * p < 450 and 1195 < r - r * pool["pairsr"] / b < 1230): stop("the shares aren't those of 0.5.0")
if not 7470 <= b <= 7481: stop(f"{b} pictures on real boards, planned are 7481")
json.dump({"made": n, "boards": b}, open(sys.argv[2], "w"))  # what the log of the training has to say
print("only the sets that are agreed, and no board for tests or for choosing in them")
