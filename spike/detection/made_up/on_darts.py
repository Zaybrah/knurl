"""Where the corners of the flights are in made-up pictures, and where each point leaves its barrel: the places that a model
takes for a tip. usage: on_darts.py <set> [more sets] [--sheet]. Writes <set>.places.pkl next to <set>.pkl, for --weigh_darts
in train.py. It works out what render.py drew from scenes.json, and compares that with the labels.
"""
import json, math, os, sys
import numpy as np
import pandas as pd

W = os.environ.get("KNURL_MADE_UP", os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../../knurl-work/synth")).replace("\\", "/") + "/"
CAL_DEG = (-9, 171, 261, 81)
# As in render.py: half a wing from the front (0) to the back (1), and how far out. It draws them in seven straight pieces.
WING = {"standard": ([0, .22, .34, .86, 1], [0, .75, 1, 1, .72]), "slim": ([0, .25, .4, .9, 1], [0, .55, .66, .66, .5]), "kite": ([0, .42, 1], [0, 1, .3]),
        "pear": ([0, .2, .45, .65, .85, 1], [0, .4, .85, 1, .92, .55]), "fantail": ([0, .3, .6, .85, 1], [0, .45, .9, 1, .8]), "heart": ([0, .3, .6, .85, 1], [0, .45, .9, 1, .8])}
STEPS = 7
SHARP = 25  # degrees that the edge has to turn for a corner


def about_z(a):
    return np.array([[math.cos(a), -math.sin(a), 0], [math.sin(a), math.cos(a), 0], [0, 0, 1]])


def camera(s):
    """The four calibration points of a scene in mm, and a function from mm on or above the board to the picture (0 to 1)."""
    t, b = math.radians(s["tilt"]), math.radians(s["side"])
    at = np.array([math.sin(t) * math.sin(b), math.sin(t) * math.cos(b), math.cos(t)]) * s["dist"]
    ahead = -at / np.linalg.norm(at); right = np.cross(ahead, [0, 1, 0]); right /= np.linalg.norm(right)
    turn = np.stack([right, np.cross(right, ahead), -ahead], 1) @ about_z(math.radians(s["roll"]))
    cal = np.array([[170 * math.sin(math.radians(g)), 170 * math.cos(math.radians(g)), 0] for g in CAL_DEG])

    def flat(p):
        q = (np.asarray(p, float).reshape(-1, 3) - at) @ turn
        return q[:, :2] / -q[:, 2:3]

    zoom = .377 / np.hypot(*flat(cal).T).max() * s["zoom"]

    def see(p):
        v = flat(p) * zoom - np.array(s["off"])
        return np.stack([.5 + v[:, 0], .5 - v[:, 1]], 1)

    return cal, see


def corners(d):
    """The corners of one wing of a drawn flight in mm: along the shaft from its front, and out from the middle of it."""
    t = np.arange(STEPS + 1) / STEPS; out = np.interp(t, *WING[d["shape"]]) * d["flight_w"]
    edge = np.stack([t * d["flight_len"], out], 1); edge = np.vstack([edge, [d["flight_len"], 0]]); found = []
    for i in range(1, STEPS + 1):
        a, b = edge[i] - edge[i - 1], edge[i + 1] - edge[i]
        turn = abs(math.degrees(math.atan2(a[0] * b[1] - a[1] * b[0], a @ b)))
        if turn >= SHARP: found.append((edge[i, 0], d["shaft_r"] * .5 + edge[i, 1]))
    return found


def places(d):
    """The places on one dart in mm, the front of the barrel first."""
    yaw, pitch = math.radians(d["yaw"]), math.radians(d["pitch"])
    axis = np.array([math.sin(yaw), math.sin(pitch), math.cos(yaw) * math.cos(pitch)]); axis /= np.linalg.norm(axis)
    x, y, c = -axis[1], axis[0], axis[2]; k = np.array([[0, 0, y], [0, 0, -x], [-y, x, 0]])
    lean = np.eye(3) + k + k @ k / (1 + c)
    front = d["point"] - d["depth"]; flight = front + d["barrel"] + d["shaft"] - d["flight_len"] * .35
    p = [[0, 0, front]] + [about_z(w * math.pi / 2) @ [r, 0, flight + z] for w in range(4) for z, r in corners(d)]
    return np.array([d["x"], d["y"], 0]) + np.array(p) @ (lean @ about_z(math.radians(d["roll"]))).T


def places_in(s):
    """All of them in the picture of a scene (0 to 1), and the labels that belong to it."""
    cal, see = camera(s); tips = [[d["x"], d["y"], 0] for d in s["darts"]]
    on = np.vstack([see(places(d)) for d in s["darts"]]) if s["darts"] else np.zeros((0, 2))
    return on, see(np.vstack([cal, tips]) if tips else cal)


def main():
    for name in [a for a in sys.argv[1:] if not a.startswith("--")]:
        scenes = {s["name"]: s for s in json.load(open(f"{W}{name}/scenes.json"))}; df = pd.read_pickle(f"{W}{name}.pkl"); out, worst = {}, 0.
        for r in df.itertuples():
            on, labels = places_in(scenes[r.img_name.rsplit(".", 1)[0]]); xy = np.asarray(r.xy, float)
            if len(xy) != len(labels): raise SystemExit(f"{name}: {r.img_name} has other darts than its scene")
            worst = max(worst, float(np.abs(labels - xy).max())); out[r.img_name] = on.astype(np.float32)
        if worst * 640 > .1: raise SystemExit(f"{name}: the scenes don't belong to these pictures, {worst * 640:.1f} pixels apart")
        pd.to_pickle(out, f"{W}{name}.places.pkl")
        print(name, len(out), "pictures,", sum(map(len, out.values())), f"places, at most {worst * 640:.4f} pixels of 640 from the labels")
        if "--sheet" in sys.argv:
            import cv2
            tiles = []
            for r in [r for r in df.itertuples() if len(out[r.img_name])][:20]:
                im = cv2.resize(cv2.imread(f"{W}images/{r.img_folder}/{r.img_name}"), (480, 480), interpolation=cv2.INTER_AREA)
                for x, y in out[r.img_name]: cv2.circle(im, (round(float(x) * 480), round(float(y) * 480)), 4, (0, 0, 255), 1, cv2.LINE_AA)
                for x, y in np.asarray(r.xy, float)[4:]: cv2.circle(im, (round(x * 480), round(y * 480)), 5, (0, 255, 0), 1, cv2.LINE_AA)
                tiles.append(im)
            while len(tiles) % 4: tiles.append(np.zeros((480, 480, 3), np.uint8))
            cv2.imwrite(f"{W}places_{name}.jpg", np.vstack([np.hstack(tiles[i:i + 4]) for i in range(0, len(tiles), 4)]), [cv2.IMWRITE_JPEG_QUALITY, 88])


if __name__ == "__main__":
    main()
