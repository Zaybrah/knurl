"""Which of the darts that measure_pairs.py saw would the camera page count? For choose_s.py."""
import numpy as np

SEEN, SURE, NEAR = .30, .65, 10.0  # the page's own limits (turn-tracker.ts): minConfidence, closeMinConfidence, matchRadiusMm


def is_counted(l):
    """Up to 10 mm from where the first dart was, the page takes a new point for that dart, unless both are there and it is sure."""
    if l["second"] < SEEN or l["away"] is None: return False
    return l["away"] > NEAR or (l["first"] >= SEEN and l["second"] >= SURE)


def extra(l): return sum(sure >= SURE or away > NEAR for sure, away in l["extra"])


def counts(p):
    """Per pair: looks in which the first dart is seen alone; of those, new dart not counted; first dart lost; false points; looks."""
    s = [l for l in p["looks"] if l["alone"] >= SEEN]
    return [len(s), sum(not is_counted(l) for l in s), sum(l["first"] < SEEN <= l["second"] for l in s), sum(extra(l) for l in p["looks"]), len(p["looks"])]


def rate(c, which=1, of=0):
    t = c.sum(0); return 100 * t[which] / max(1, t[of])
