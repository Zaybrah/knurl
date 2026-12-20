import { isValidFinish } from "./checkout";
import { ALL_SEGMENTS, isDouble, segmentValue, type Segment } from "./segment";
import { DARTS_PER_TURN, type EnteredVisit, type X01Config } from "./types";

/** The most one visit can score: three treble 20s. */
export const MAX_VISIT = 180;

interface Situation {
  remaining: number;
  /** The player has scored in this leg (always true for straight in). */
  opened: boolean;
  config: Pick<X01Config, "inMode" | "outMode">;
}

// Segments that behave the same for a visit (value, opens a double-in, valid finish) are tried once.
const kindsCache = new Map<string, Segment[]>();
function kinds(outMode: X01Config["outMode"]): Segment[] {
  let k = kindsCache.get(outMode);
  if (!k) {
    const seen = new Map<string, Segment>();
    for (const s of ALL_SEGMENTS) {
      const key = `${segmentValue(s)}|${isDouble(s)}|${isValidFinish(s, outMode)}`;
      if (!seen.has(key)) seen.set(key, s);
    }
    k = [...seen.values()];
    kindsCache.set(outMode, k);
  }
  return k;
}

const minLeft = (outMode: X01Config["outMode"]) => (outMode === "straight" ? 0 : 2);

/**
 * Whether some `darts` darts, thrown from this situation, end the visit the way described: scoring
 * exactly `total` and finishing the leg with the last dart (`finish`), scoring `total` without
 * finishing (all darts thrown), or going bust with the last dart (`total` ignored).
 */
function possible(at: Situation, total: number, darts: number, end: "finish" | "score" | "bust"): boolean {
  const { remaining, config } = at;
  const floor = minLeft(config.outMode);
  const segments = kinds(config.outMode);
  const step = (k: number, scored: number, open: boolean): boolean => {
    for (const s of segments) {
      const nowOpen = open || isDouble(s);
      const after = scored + (nowOpen ? segmentValue(s) : 0);
      const left = remaining - after;
      const last = k + 1 === darts;
      if (left < 0 || (left > 0 && left < floor) || (left === 0 && !isValidFinish(s, config.outMode))) {
        // A bust ends the visit: it only fits when it is the last dart.
        if (end === "bust" && last) return true;
        continue;
      }
      if (left === 0) {
        if (end === "finish" && last && after === total) return true;
        continue;
      }
      if (end !== "bust" && after > total) continue;
      if (last) {
        if (end === "score" && after === total) return true;
        continue;
      }
      if (step(k + 1, after, nowOpen)) return true;
    }
    return false;
  };
  return step(0, 0, at.opened || config.inMode === "straight");
}

/** True when `total` with `darts` darts finishes from `remaining` (the checkout predicate replays use). */
export function canCheckOut(at: Situation, darts: number): boolean {
  return darts >= 1 && darts <= DARTS_PER_TURN && possible(at, at.remaining, darts, "finish");
}

/** True when three darts thrown from this situation can score `total` without finishing or busting. */
export function canScore(at: Situation, total: number): boolean {
  return possible(at, total, DARTS_PER_TURN, "score");
}

const plural = (n: number) => (n === 1 ? "1 dart" : `${n} darts`);

/**
 * Why a visit entered as a total cannot be what happened, in words for the player, or null when it can.
 * A total that would bust is refused too: the player enters Bust instead.
 */
export function visitProblem(at: Situation, visit: EnteredVisit): string | null {
  const { total, darts, bust } = visit;
  const { remaining } = at;
  if (!Number.isInteger(darts) || darts < 1 || darts > DARTS_PER_TURN) return "A visit has 1 to 3 darts";
  if (bust) {
    if (total !== 0) return "A bust scores nothing";
    if (possible(at, 0, darts, "bust")) return null;
    if (darts < DARTS_PER_TURN && possible(at, 0, DARTS_PER_TURN, "bust")) {
      return `You can't bust from ${remaining} with ${plural(darts)}`;
    }
    return `You can't bust from ${remaining}`;
  }
  if (!Number.isInteger(total) || total < 0 || total > MAX_VISIT) return `A visit scores 0 to ${MAX_VISIT}`;
  const left = remaining - total;
  if (left < 0 || (left > 0 && left < minLeft(at.config.outMode))) {
    return `${total} from ${remaining} is a bust. Enter Bust instead`;
  }
  if (left === 0) {
    if (canCheckOut(at, darts)) return null;
    if (!canCheckOut(at, DARTS_PER_TURN)) return `${remaining} can't be checked out in one visit`;
    return `${remaining} can't be checked out with ${plural(darts)}`;
  }
  if (darts !== DARTS_PER_TURN) return "A visit that doesn't finish has 3 darts";
  if (possible(at, total, DARTS_PER_TURN, "score")) return null;
  if (
    !at.opened &&
    at.config.inMode === "double" &&
    possible({ ...at, opened: true }, total, DARTS_PER_TURN, "score")
  ) {
    return `${total} isn't possible: double in starts with a double`;
  }
  return `No three darts score ${total}`;
}
