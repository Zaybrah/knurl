import { ALL_SEGMENTS, baseNumber, isDouble, isTreble, segmentValue, type Segment } from "./segment";
import type { X01Config } from "./types";

type OutMode = X01Config["outMode"];

export function isValidFinish(s: Segment, outMode: OutMode): boolean {
  if (s === "MISS") return false;
  if (outMode === "straight") return true;
  if (outMode === "master") return isDouble(s) || isTreble(s);
  return isDouble(s);
}

// Preferred doubles to finish on: the ones that split into further doubles when missed inside.
const DOUBLE_PREFERENCE: Segment[] = [
  ...(["D20", "D16", "D18", "D12", "D10", "D8", "D14", "D6", "D4", "D2"] as const),
  ...(["D19", "D17", "D15", "D13", "D11", "D9", "D7", "D5", "D3", "D1"] as const),
];

/**
 * How hard or awkward a setup dart is. Singles are the biggest targets; trebles are next, high
 * trebles preferred; bulls and doubles are a last resort.
 */
function setupCost(s: Segment): number {
  if (s === "SB") return 3;
  if (s === "DB") return 4;
  const n = baseNumber(s);
  if (isTreble(s)) return 2 + (20 - n) * 0.1;
  if (isDouble(s)) return 5 + (20 - n) * 0.1;
  return 1;
}

/** How good a segment is to finish on; null when it is not a valid finish. */
function finishCost(s: Segment, outMode: OutMode): number | null {
  if (!isValidFinish(s, outMode)) return null;
  if (s === "DB") return 2.5;
  const rank = DOUBLE_PREFERENCE.indexOf(s);
  if (rank >= 0) return rank * 0.1;
  if (s === "SB") return 3;
  if (isTreble(s)) return 1 + (20 - baseNumber(s)) * 0.1;
  return 0; // singles, straight out
}

const SCORING = ALL_SEGMENTS.filter((s) => s !== "MISS");
// Highest trebles first, so ties between equal-cost routes resolve the conventional way.
const SETUPS = [...SCORING].sort((a, b) => setupCost(a) - setupCost(b) || segmentValue(b) - segmentValue(a));
const bestSetupByValue = new Map<number, Segment>();
for (const s of SETUPS) if (!bestSetupByValue.has(segmentValue(s))) bestSetupByValue.set(segmentValue(s), s);

const finalsCache = new Map<OutMode, { s: Segment; cost: number }[]>();
function finals(outMode: OutMode) {
  let f = finalsCache.get(outMode);
  if (!f) {
    f = SCORING.flatMap((s) => {
      const cost = finishCost(s, outMode);
      return cost === null ? [] : [{ s, cost }];
    }).sort((a, b) => a.cost - b.cost);
    finalsCache.set(outMode, f);
  }
  return f;
}

/**
 * A route to finish `remaining` in at most `dartsLeft` darts: the fewest darts, then the easiest
 * route by setup and finishing preference (for example 80 = T20 D10, 61 = T15 D8). Null if none.
 */
export function suggestCheckout(remaining: number, dartsLeft: number, outMode: OutMode = "double"): Segment[] | null {
  if (!Number.isInteger(remaining) || remaining <= 0 || dartsLeft <= 0) return null;
  const fs = finals(outMode);
  const one = fs.find((f) => segmentValue(f.s) === remaining);
  if (one) return [one.s];
  let best: { route: Segment[]; cost: number } | null = null;
  const consider = (route: Segment[], cost: number) => {
    if (!best || cost < best.cost - 1e-9) best = { route, cost };
  };
  if (dartsLeft >= 2) {
    for (const f of fs) {
      const s = bestSetupByValue.get(remaining - segmentValue(f.s));
      if (s) consider([s, f.s], setupCost(s) + f.cost);
    }
    if (best) return (best as { route: Segment[] }).route;
  }
  if (dartsLeft >= 3) {
    for (const f of fs) {
      for (const s1 of SETUPS) {
        const s2 = bestSetupByValue.get(remaining - segmentValue(f.s) - segmentValue(s1));
        if (s2) consider([s1, s2, f.s], setupCost(s1) + setupCost(s2) + f.cost);
      }
    }
  }
  return best ? (best as { route: Segment[] }).route : null;
}

/** True when `remaining` can be finished with one dart. Darts thrown at such a score count as checkout attempts. */
export function isOneDartFinish(remaining: number, outMode: OutMode): boolean {
  return finals(outMode).some((f) => segmentValue(f.s) === remaining);
}
