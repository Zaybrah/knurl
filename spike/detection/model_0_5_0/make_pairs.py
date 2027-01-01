"""Pairs of pictures: the same scene with one dart, and with a second dart 5 to 11 mm beside it. Only writes the recipes.

usage: make_pairs.py <pairs> <seed> [--name pairs-made]     after gen.py check <boards> <pairs> <seed> --name <the same>

<name>-a has only the first dart and <name>-b both. Everything else is the same in the two: board, lamp, camera, noise. So what
a model does differently comes from the second dart. render.py and finish.py then make the pictures as always.
More pairs with the same seed begin with the same ones: pictures that are there stay good.
"""
import copy, json, math, os, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__)).replace("\\", "/")
sys.path[:0] = [HERE + "/../real_boards", HERE + "/.."]
import scenes as real

NEAR, FAR, EDGE = 5.0, 11.0, 168.0  # the page takes a new point for the old dart up to 10 mm: this lies around that


def beside(rng, i, at):
    """A place 5 to 11 mm from `at`, y up. Directions go round in 8 steps and distances in 3, so that every kind comes up equally often."""
    part = (FAR - NEAR) / 3
    for _ in range(200):
        turn = math.radians(45 * (i % 8) + rng.uniform(-22.5, 22.5)); d = NEAR + part * (i % 3) + rng.uniform(0, part)
        to = (at[0] + d * math.sin(turn), at[1] + d * math.cos(turn))
        if math.hypot(*to) < EDGE: return to, d
    return None, None


def place(rng):
    """Where the first dart is: a treble as players aim, the bull, a double, or anywhere."""
    u = rng.random()
    if u < .45: a, r = math.radians(rng.choice([0, 0, 198, 162, 18, -18]) + rng.normal(0, 7)), 103 + rng.normal(0, 14)
    elif u < .55: a, r = rng.uniform(0, 6.28), abs(rng.normal(0, 10))
    elif u < .65: a, r = rng.uniform(0, 6.28), rng.uniform(158, 166)
    else: a, r = rng.uniform(0, 6.28), 160 * math.sqrt(rng.random())
    return min(r, 166) * math.sin(a), min(r, 166) * math.cos(a)


def two(s, first, second, about):
    """The two scenes of a pair."""
    a, b = copy.deepcopy(s), copy.deepcopy(s); a["name"], b["name"] = s["name"] + "-a", s["name"] + "-b"
    a["darts"], b["darts"] = [first], [copy.deepcopy(first), second]; a["pair"] = b["pair"] = about
    return a, b


def made(n, seed, name):
    folder = f"{os.environ['KNURL_MADE_UP']}/{name}/".replace("\\", "/"); S = json.load(open(folder + "scenes.json")); out = []
    if len(S) != n or any("pair" in s for s in S): sys.exit(f"{name}/scenes.json isn't fresh from gen.py")
    for i, s in enumerate(S):
        g = real.Dice(seed, i, "check"); rng = g.rng; main = g.gen["look_of_darts"](); lean = (g.U(-14, 14), g.U(-6, 26))
        def dart(at): d = dict(main); d.update(x=at[0], y=at[1], yaw=lean[0] + float(rng.normal(0, 7)), pitch=lean[1] + float(rng.normal(0, 7)), roll=g.U(0, 90), depth=g.U(3, 9)); return d
        to = None
        while to is None: at = place(rng); to, d = beside(rng, i, at)
        # As a phone in a game stands: about a metre away, half of them well to the side. In blocks of 48, so that both have every direction and distance.
        aside = i // 48 % 2 == 0; s["tilt"] = g.U(28, 48) if aside else g.U(0, 26)
        s["side"] = (g.U(80, 150) if rng.random() < .5 else g.U(210, 280)) if aside else g.U(150, 210)
        s["dist"], s["zoom"], s["roll"] = g.U(850, 1200), g.U(.95, 1.05), float(rng.normal(0, 2)); s.pop("dark", None)
        for l in s["lamps"]:
            if l.get("flash"): l["power"] = (s["dist"] / 1000) ** 2
        out += two(s, dart(at), dart(to), {"mm": round(d, 2), "aside": aside, "kind": "made"})
    json.dump(out, open(folder + "scenes.json", "w")); print(name, len(out) // 2, "pairs")


if __name__ == "__main__":
    made(int(sys.argv[1]), int(sys.argv[2]), sys.argv[sys.argv.index("--name") + 1] if "--name" in sys.argv else "pairs-made")
