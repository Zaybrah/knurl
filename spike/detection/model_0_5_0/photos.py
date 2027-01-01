"""Puts the photos of real boards in KNURL_REAL as they were used for model 0.5.0. It downloads nothing.

usage: photos.py <folder with the downloaded originals>     any names, also in folders: they are found by their SHA-256

photos/backs.json and photos/backs-h6.json list every photo, with the points that we measured on it. `sha256` is that of the original,
the same as in photos.csv of the release. Most are used as they are. From the others a square was cut: `cut` is its left, top and size in
pixels. Past the edge it is black, and a square of more than 1600 pixels was made smaller.
"""
import glob, hashlib, json, os, shutil, sys
import cv2

HERE = os.path.dirname(os.path.abspath(__file__)) + "/photos/"
CHOOSE = ("striker-wall", "striker-carpet", "black-bull")  # only to choose the round with


def cut(im, x, y, s):
    h, w = im.shape[:2]; c = cv2.copyMakeBorder(im[max(0, y):min(h, y + s), max(0, x):min(w, x + s)], max(0, -y), max(0, y + s - h), max(0, -x), max(0, x + s - w), cv2.BORDER_CONSTANT)
    return cv2.resize(c, (1600, 1600), interpolation=cv2.INTER_AREA) if s > 1600 else c


def main():
    R = os.environ["KNURL_REAL"].replace("\\", "/") + "/"; there = {hashlib.sha256(open(f, "rb").read()).hexdigest(): f for f in glob.glob(sys.argv[1] + "/**/*", recursive=True) if os.path.isfile(f)}; lists = {n: json.load(open(f"{HERE}{n}.json", encoding="utf8")) for n in ("backs", "backs-h6")}
    lack = sorted({p.get("original") or p["source"] for v in lists.values() for p in v if p["sha256"] not in there})
    if lack: sys.exit(f"{len(lack)} photos aren't there:\n" + "\n".join(lack))
    for v in lists.values():
        for p in v:
            os.makedirs(os.path.dirname(R + p["file"]), exist_ok=True)
            if "cut" in p: cv2.imwrite(R + p["file"], cut(cv2.imread(there[p["sha256"]]), *p["cut"]))
            else: shutil.copy(there[p["sha256"]], R + p["file"])
    A, B = lists["backs"], lists["backs-h6"]; six = {p["board"] for p in B}; lists["backs-pairs"] = [p for p in A if p["board"] not in CHOOSE and p["board"] not in six] + B
    for n, v in lists.items(): json.dump(v, open(f"{R}{n}.json", "w", encoding="utf8"), indent=1)
    shutil.copy(HERE + "test-only.json", R); print({n: len(v) for n, v in lists.items()}, "photos of", len({p["board"] for p in A + B}), "boards")


if __name__ == "__main__":
    main()
