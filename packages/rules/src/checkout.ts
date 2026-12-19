import { ALL_SEGMENTS, isDouble, isTreble, segmentValue, type Segment } from "./segment";
import type { X01Config } from "./types";

export function isValidFinish(s: Segment, outMode: X01Config["outMode"]): boolean {
  if (s === "MISS") return false;
  if (outMode === "straight") return true;
  if (outMode === "master") return isDouble(s) || isTreble(s);
  return isDouble(s);
}

const DOUBLE_PREFERENCE: Segment[] = [
  "D20",
  "D16",
  "D18",
  "D12",
  "D10",
  "D8",
  "D14",
  "D6",
  "D4",
  "D2",
  "D19",
  "D17",
  "D15",
  "D13",
  "D11",
  "D9",
  "D7",
  "D5",
  "D3",
  "D1",
  "DB",
];

const scoring = ALL_SEGMENTS.filter((s) => s !== "MISS");
// Setup darts: big trebles first, then singles, then bulls and doubles.
const SETUP_ORDER: Segment[] = [...scoring].sort(
  (a, b) => setupRank(a) - setupRank(b) || segmentValue(b) - segmentValue(a),
);
function setupRank(s: Segment): number {
  if (isTreble(s)) return 0;
  if (s.startsWith("S")) return 1;
  if (s === "SB" || s === "DB") return 2;
  return 3;
}

function finishOrder(outMode: X01Config["outMode"]): Segment[] {
  if (outMode === "double") return DOUBLE_PREFERENCE;
  const extra = SETUP_ORDER.filter((s) => !DOUBLE_PREFERENCE.includes(s) && isValidFinish(s, outMode));
  return [...DOUBLE_PREFERENCE, ...extra];
}

const firstSetupByValue = new Map<number, Segment>();
for (const s of SETUP_ORDER) if (!firstSetupByValue.has(segmentValue(s))) firstSetupByValue.set(segmentValue(s), s);

/** A route to finish `remaining` in at most `dartsLeft` darts, using as few darts as possible, or null. */
export function suggestCheckout(
  remaining: number,
  dartsLeft: number,
  outMode: X01Config["outMode"] = "double",
): Segment[] | null {
  if (remaining <= 0 || dartsLeft <= 0) return null;
  const finals = finishOrder(outMode);
  for (const f of finals) if (segmentValue(f) === remaining) return [f];
  if (dartsLeft >= 2) {
    for (const f of finals) {
      const s = firstSetupByValue.get(remaining - segmentValue(f));
      if (s) return [s, f];
    }
  }
  if (dartsLeft >= 3) {
    for (const f of finals) {
      for (const s1 of SETUP_ORDER) {
        const s2 = firstSetupByValue.get(remaining - segmentValue(f) - segmentValue(s1));
        if (s2) return [s1, s2, f];
      }
    }
  }
  return null;
}

/** True when `remaining` can be finished with one dart. Darts thrown at such a score count as checkout attempts. */
export function isOneDartFinish(remaining: number, outMode: X01Config["outMode"]): boolean {
  return finishOrder(outMode).some((s) => segmentValue(s) === remaining);
}
