"""Makes the pictures of <KNURL_REAL>/<set>/scenes.json, a portion at a time, and the labels in the form that train.py reads.

usage: make.py <set> [--device CPU|OPTIX] [--blender path] [--portion 100] [--first n] [--until HH:MM] [--workers 6]
               [--twin <set> --twin_backs <backs> --twin_empty 1] [--inside]

The pictures go to <KNURL_MADE_UP>/images/<set>, and <set>.pkl beside it. It can be stopped and started again: pictures
that are there stay. While Blender renders one portion, the previous one is finished and the next one prepared.
--twin: a second set with the same darts in the same places, in the photos of --twin_backs, which have to show the same boards
from the same spot. That takes no more rendering. --twin_empty: the part of the pictures without darts that this set keeps.
--inside: draws the part of every point that is inside the board too, so that a dart runs on a few mm past its mark. That was a
mistake in the pictures of models 0.4.0 and 0.5.0. It's only for making those again.
"""
import argparse, datetime, json, os, shutil, subprocess, sys, time
from concurrent.futures import ProcessPoolExecutor
import cv2
import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "..")]
from paste import paste
from scenes import SIDE, W, cut_of, files, light

MADE = os.environ.get("KNURL_MADE_UP", os.path.join(HERE, "../../../../knurl-work/synth")).replace("\\", "/") + "/"

KEEP = float(os.environ.get("KNURL_KEEP_GB", "20"))  # stops when less than this is free on the disk


def prepare(job):
    cv2.setNumThreads(1); s, p, work, twin = job
    if twin: cv2.imwrite(f"{work}{s['name']}-twin.png", cut_of(s, twin))
    return files(s, p, work)


def finish(job):
    cv2.setNumThreads(1); s, work, out, twin = job
    # The twin first: a picture counts as made when the one of the set itself is there.
    for end, where in (("-twin", twin), ("", out)):
        if not where: continue
        back = cv2.imread(f"{work}{s['name']}{end}.png"); im = back
        if s["darts"]:
            if not os.path.exists(f"{work}{s['name']}.npz"): return s["name"]
            t = dict(s, field=light(back, np.array(s["xy"][:4]) * SIDE)) if end else s
            with np.load(f"{work}{s['name']}.npz") as r: im = paste(t, back, r["dart"], r["shade"].astype(np.float32), r["level"].astype(np.float32))
        cv2.imwrite(where + s["name"] + ".tmp.jpg", im, [cv2.IMWRITE_JPEG_QUALITY, int(np.random.default_rng((s["seed"], 2)).integers(80, 95))]); os.replace(where + s["name"] + ".tmp.jpg", where + s["name"] + ".jpg")
    return None


def labels(name, scenes, empty=1.0):
    scenes = [s for s in scenes if s["darts"] or empty >= 1 or np.random.default_rng((s["seed"], 3)).random() < empty]
    there = [s for s in scenes if os.path.exists(f"{MADE}images/{name}/{s['name']}.jpg")]
    pd.DataFrame([{"img_folder": name, "img_name": s["name"] + ".jpg", "xy": s["xy"], "tilt": s["tilt"], "light": s["lamp"]["kind"]} for s in there]).to_pickle(f"{MADE}{name}.pkl"); return there


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("set"); ap.add_argument("--backs", default="backs"); ap.add_argument("--device", default="CPU"); ap.add_argument("--blender", default="C:/Program Files/Blender Foundation/Blender 5.3/blender.exe"); ap.add_argument("--portion", type=int, default=100)
    ap.add_argument("--first", type=int, default=0, help="only so many from the start of the recipe"); ap.add_argument("--until", help="start no new portion after this time"); ap.add_argument("--twin"); ap.add_argument("--twin_backs"); ap.add_argument("--twin_empty", type=float, default=1.0); ap.add_argument("--workers", type=int, default=6); ap.add_argument("--inside", action="store_true", help="as for models 0.4.0 and 0.5.0: with the part of the points that is inside the board"); a = ap.parse_args()
    P = {p["id"]: p for p in json.load(open(f"{W}{a.backs}.json", encoding="utf8"))}; scenes = json.load(open(f"{W}{a.set}/scenes.json")); scenes = scenes[:a.first] if a.first else scenes; out = f"{MADE}images/{a.set}/"; os.makedirs(out, exist_ok=True); twin, P2 = None, {}
    if a.twin:
        P2 = {p["id"]: p for p in json.load(open(f"{W}{a.twin_backs}.json", encoding="utf8"))}; twin = f"{MADE}images/{a.twin}/"; os.makedirs(twin, exist_ok=True)
        if any(s["photo"] not in P2 or P2[s["photo"]]["cal"] != P[s["photo"]]["cal"] for s in scenes): sys.exit("--twin_backs doesn't have the same photos")
    todo = [s for s in scenes if not os.path.exists(out + s["name"] + ".jpg")]; parts = [todo[i:i + a.portion] for i in range(0, len(todo), a.portion)]; t0, made, failed = time.time(), 0, []; print("START", a.set, len(todo), "to make of", len(scenes), flush=True); late = None
    if a.until: now = datetime.datetime.now(); late = datetime.datetime.combine(now.date(), datetime.time.fromisoformat(a.until)); late += datetime.timedelta(days=late < now)

    def work(k): return f"{W}{a.set}/work{k}/"

    def ready(pool, k):
        os.makedirs(work(k), exist_ok=True); return [pool.submit(prepare, (s, P[s["photo"]], work(k), P2.get(s["photo"]))) for s in parts[k]] if k < len(parts) else []

    def close(pool, k, got):
        bad = [x for x in pool.map(finish, [(s, work(k), out, twin) for s in got]) if x]; shutil.rmtree(work(k), ignore_errors=True); return bad

    with ProcessPoolExecutor(a.workers) as pool:
        nxt = ready(pool, 0); before = None
        for k in range(len(parts)):
            if late and datetime.datetime.now() > late: print("STOP: it is", a.until, flush=True); shutil.rmtree(work(k), ignore_errors=True); break
            if shutil.disk_usage(W).free < KEEP * 1e9: print(f"STOP: less than {KEEP:g} GB free", flush=True); break
            got = [f.result() for f in nxt]; json.dump([s for s in got if s["darts"]], open(work(k) + "job.json", "w")); log = open(f"{W}{a.set}/blender.log", "a")
            run = subprocess.Popen([a.blender, "-b", "--factory-startup", "-P", os.path.join(HERE, "render.py"), "--", work(k), a.device, *["inside"] * a.inside], stdout=log, stderr=log); nxt = ready(pool, k + 1) if k + 1 < len(parts) else []
            if before: failed += close(pool, *before)
            code = run.wait(); log.close()
            if code or "DONE" not in open(f"{W}{a.set}/blender.log", errors="replace").read()[-3000:]: print(f"BLENDER STOPPED in portion {k} (code {code}), see blender.log", flush=True)
            before = (k, got); made += len(got); print(f"MADE {made} of {len(todo)}, {(time.time() - t0) / made:.2f} s each", flush=True)
        if before: failed += close(pool, *before)
    if a.twin: print("TWIN", a.twin, len(labels(a.twin, scenes, a.twin_empty)), "pictures", flush=True)
    there = labels(a.set, scenes); print("DONE", a.set, len(there), "pictures,", sum(len(s["darts"]) for s in there), "darts,", len(failed), "failed", failed[:5], flush=True)
    if failed or len(there) < len(scenes): sys.exit(2)


if __name__ == "__main__":
    main()
