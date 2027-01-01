import { suggestCheckout } from "./checkout";
import { generator } from "./random";
import { DARTS_PER_TURN, PRACTICE_ROUNDS, type CheckoutsConfig } from "./types";

type Range = CheckoutsConfig["range"];

/** The finishes a range deals: up to 60, 61 to 100, 101 to 170 or all, leaving out the ones three darts can't finish. */
export const CHECKOUT_RANGES: Record<Range, { from: number; to: number }> = {
  low: { from: 2, to: 60 },
  mid: { from: 61, to: 100 },
  high: { from: 101, to: 170 },
  all: { from: 2, to: 170 },
};
export const CHECKOUT_ROUNDS = PRACTICE_ROUNDS;
export const MAX_CHECKOUT_ROUNDS = 30;

/** The numbers a range can deal, worked out once per range (finding routes for 101 to 170 takes a few ms). */
const pools = new Map<Range, number[]>();
function poolFor(range: Range): number[] {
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
export function checkoutTargets(config: Pick<CheckoutsConfig, "range" | "rounds" | "seed">): number[] {
  const pool = poolFor(config.range);
  const next = generator(config.seed);
  const out: number[] = [];
  while (out.length < config.rounds) {
    const v = pool[Math.floor(next() * pool.length)]!;
    if (v !== out.at(-1)) out.push(v);
  }
  return out;
}
