"""Makes the darts of a recipe that is there already more like real ones. The boards, the places, the light and the camera stay.

usage: as_real.py <folder>/scenes.json [<new folder>/scenes.json]

1. How much of a point shows. gen.py and scenes.py let 20 mm show, in the middle, and 10 to 31 at the ends. On real boards it was about 14 mm in
   the middle on one (8 in 10 between 10 and 19) and about 20 on another (14 to 28). So the short ones are missing. This makes it 15 mm in the
   middle and 5 to 28 at the ends. The darts of one turn are nearly the same, because they are of one player in one board. At least 3 mm is inside.
2. The dark spot where a point goes in, on photos only. It was too wide: 3 mm past a real point the board is as light as further on (68 darts).
   The recipe says "spot": "narrow", and paste.py goes by that. A recipe without it gets the wide spot, as for models 0.4.0 and 0.5.0.

A dart gets the same depth wherever it comes back: in both pictures of a pair and in every picture of a turn. That goes by the seed of the
scene and its place in the list. A recipe that had this already is refused.
"""
import json, os, sys
import numpy as np

SHOWS, SHAPE = (5.0, 28.0), (2, 2.4)  # mm of the point that show, and how the turns are spread over that
APART, INSIDE = 1.2, 3.0  # mm between the darts of a turn (one sigma), and the least that is inside the board


def shows(seed, j, point):
    """How much of the point of dart `j` shows, in mm."""
    low, high = SHOWS
    turn = low + (high - low) * float(np.random.default_rng((int(seed), 13)).beta(*SHAPE))
    own = float(np.random.default_rng((int(seed), 13, j)).normal(0, APART))
    return min(max(low, min(high, turn + own)), point - INSIDE)


def as_real(scenes):
    if any("depth_of" in s for s in scenes): raise SystemExit("these darts are like real ones already")
    return [dict(s, depth_of="real darts", **({"spot": "narrow"} if "photo" in s else {}), darts=[dict(d, depth=d["point"] - shows(s["seed"], j, d["point"])) for j, d in enumerate(s["darts"])]) for s in scenes]


def main():
    old, new = sys.argv[1], sys.argv[-1]
    scenes = as_real(json.load(open(old, encoding="utf8"))); os.makedirs(os.path.dirname(os.path.abspath(new)), exist_ok=True)
    json.dump(scenes, open(new + ".tmp", "w")); os.replace(new + ".tmp", new)
    v = [d["point"] - d["depth"] for s in scenes for d in s["darts"]]
    print(f"{len(scenes)} scenes, {len(v)} darts; of the point shows {np.median(v):.1f} mm in the middle, 8 in 10 {np.percentile(v, 10):.1f} to {np.percentile(v, 90):.1f}; on photos {sum('photo' in s for s in scenes)}")


if __name__ == "__main__":
    main()
