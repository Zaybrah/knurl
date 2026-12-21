import { isValidFinish, suggestCheckout } from "./checkout";
import type { Scorer } from "./engine";
import { segmentValue, type Segment } from "./segment";
import { DARTS_PER_TURN, type CheckoutConfig } from "./types";

/** The finishes a range deals: up to 60, 61 to 100, or 101 to 170, leaving out the ones three darts can't finish. */
export const CHECKOUT_RANGES: Record<CheckoutConfig["range"], { from: number; to: number }> = {
  low: { from: 2, to: 60 },
  mid: { from: 61, to: 100 },
  high: { from: 101, to: 170 },
};
export const CHECKOUT_ROUNDS = 10;
export const MAX_CHECKOUT_ROUNDS = 30;

/** mulberry32: a small, well-mixed 32-bit generator, so a seed always deals the same finishes everywhere. */
function generator(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The numbers a range can deal, worked out once per range (finding routes for 101 to 170 takes a few ms). */
const pools = new Map<CheckoutConfig["range"], number[]>();
function poolFor(range: CheckoutConfig["range"]): number[] {
  let pool = pools.get(range);
  if (!pool) {
    const { from, to } = CHECKOUT_RANGES[range];
    pool = [];
    for (let v = from; v <= to; v++) if (suggestCheckout(v, DARTS_PER_TURN, "double")) pool.push(v);
    pools.set(range, pool);
  }
  return pool;
}

/** The finishes a game deals, in order: from the seed, never the same twice in a row. Pure. */
export function checkoutTargets(config: CheckoutConfig): number[] {
  const pool = poolFor(config.range);
  const next = generator(config.seed);
  const out: number[] = [];
  while (out.length < config.rounds) {
    const v = pool[Math.floor(next() * pool.length)]!;
    if (v !== out.at(-1)) out.push(v);
  }
  return out;
}

/**
 * Checkout practice: every player gets the same finishes, one visit each, under double out. A visit
 * ends at the checkout, a bust or the third dart. The game ends when everyone has had every finish; most
 * checkouts wins (on a tie `winner` is the first of them, and gameTie says who shares it). A dart's
 * `marks` is 1 when it checked out.
 */
export function checkoutScorer(config: CheckoutConfig) {
  const n = config.players.length;
  const targets = checkoutTargets(config);
  /** Checkouts per player. */
  const made = Array<number>(n).fill(0);
  /** Finishes each player has had. */
  const played = Array<number>(n).fill(0);
  /** What the current visit has left to finish. */
  const left = { value: targets[0]! };
  let darts = 0;
  let checkedOut = false;
  const allDone = () => played.every((r) => r >= targets.length);
  /** The visit is over: on to the next finish, or the end of the game. */
  const end = (p: number): "win" | null => {
    played[p]!++;
    if (!allDone()) return null;
    return "win";
  };
  const scorer: Scorer = {
    startTurn(p) {
      darts = 0;
      checkedOut = false;
      left.value = targets[Math.min(played[p]!, targets.length - 1)]!;
    },
    dart(p, d) {
      darts++;
      const before = left.value;
      const points = segmentValue(d.segment);
      const after = before - points;
      const bust = after < 0 || after === 1 || (after === 0 && !isValidFinish(d.segment, "double"));
      const base = { points, remainingBefore: before };
      if (bust) {
        const won = end(p);
        return won
          ? { ...base, marks: 0, outcome: "win", winner: leader(), bust: true }
          : { ...base, marks: 0, outcome: "bust" };
      }
      left.value = after;
      if (after === 0) {
        checkedOut = true;
        made[p]!++;
        const won = end(p);
        return { ...base, marks: 1, outcome: won ? "win" : "done", ...(won && { winner: leader() }) };
      }
      if (darts < DARTS_PER_TURN) return { ...base, marks: 0, outcome: "ok" };
      const won = end(p);
      return won ? { ...base, marks: 0, outcome: "win", winner: leader() } : { ...base, marks: 0, outcome: "done" };
    },
    endTurn() {
      return checkedOut ? 1 : 0;
    },
  };
  const leader = () => made.indexOf(Math.max(...made));
  /** The route for the current visit with the darts it has left, or null. */
  const routeFor = (dartsLeft: number): Segment[] | null =>
    dartsLeft > 0 && left.value > 1 ? suggestCheckout(left.value, dartsLeft, "double") : null;
  return { scorer, targets, made, played, left, routeFor };
}
