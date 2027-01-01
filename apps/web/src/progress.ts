import { DOUBLES, type DoubleRecord, type Segment } from "@knurl/rules";

/** The charts, in the order of the page. A newer server can have others, which aren't shown. */
const KINDS = [
  ...(["x01", "cricket", "bobs27", "clock", "checkout", "checkout-turns", "121", "doubles"] as const),
  ...(["high-score", "halve-it", "shanghai"] as const),
] as const;
type HistoryKind = (typeof KINDS)[number];

/** One game in a player's history (GET …/stats): see HistoryEntry on the server. */
export interface HistoryEntry {
  at: number;
  kind: HistoryKind;
  value: number;
  darts: number;
  highest?: number;
  weakest?: true;
  shanghai?: true;
}

export interface ProgressPoint {
  label: string;
  value: number;
}

export interface ProgressSeries {
  kind: HistoryKind;
  title: string;
  /** "by day" when the games span two days or more, otherwise "per game". */
  by: "day" | "game";
  points: ProgressPoint[];
  /** How a value is shown: "52.3", "2.10", "497", "64%". */
  format: (v: number) => string;
  /** Under the chart. */
  note?: string;
}

const TITLES: Record<HistoryKind, string> = {
  x01: "3-dart average",
  cricket: "Marks per round",
  bobs27: "Bob's 27 score",
  clock: "Around the Clock hit rate",
  checkout: "Checkouts",
  "checkout-turns": "Checkouts, three turns",
  "121": "121, finishes made",
  doubles: "Weakest doubles hit rate",
  "high-score": "High score",
  "halve-it": "Halve it",
  shanghai: "Shanghai hit rate",
};
const whole = (v: number) => String(Math.round(v));
const percent = (v: number) => `${Math.round(v)}%`;
const FORMATS: Record<HistoryKind, (v: number) => string> = {
  x01: (v) => v.toFixed(1),
  cricket: (v) => v.toFixed(2),
  bobs27: whole,
  clock: percent,
  checkout: percent,
  "checkout-turns": percent,
  "121": percent,
  doubles: percent,
  "high-score": whole,
  "halve-it": whole,
  shanghai: percent,
};

/** At most this many bars per chart: the most recent days or games. */
export const MAX_POINTS = 10;

const dayKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};
const dayLabel = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/**
 * A player's history (newest first) as one chart per kind of game with at least two results, oldest on the
 * left. Days in the device's time zone. A day's value weighs each game by its darts (an average over every
 * dart thrown that day); where a game has one result it takes the mean.
 */
export function progressSeries(history: readonly HistoryEntry[]): ProgressSeries[] {
  const out: ProgressSeries[] = [];
  for (const kind of KINDS) {
    const games = history.filter((h) => h.kind === kind).reverse();
    if (games.length < 2) continue;
    const days = new Map<string, HistoryEntry[]>();
    for (const g of games) days.set(dayKey(g.at), [...(days.get(dayKey(g.at)) ?? []), g]);
    const byDay = days.size >= 2;
    const points = byDay
      ? [...days.values()].map((day) => ({ label: dayLabel(day[0]!.at), value: dayValue(kind, day) }))
      : games.map((g, i) => ({ label: `${i + 1}`, value: g.value }));
    const shown = (byDay ? [...days.values()] : games.map((g) => [g])).slice(-MAX_POINTS).flat();
    const note = noteFor(kind, shown);
    out.push({
      kind,
      title: TITLES[kind],
      by: byDay ? "day" : "game",
      points: points.slice(-MAX_POINTS),
      format: FORMATS[kind],
      ...(note !== null && { note }),
    });
  }
  return out;
}

/** What the games in the chart need to be understood. */
function noteFor(kind: HistoryKind, games: readonly HistoryEntry[]): string | null {
  if (kind === "121") {
    const highest = Math.max(0, ...games.map((g) => g.highest ?? 0));
    return highest > 0 ? `Highest finish: ${highest}` : null;
  }
  if (kind === "shanghai") {
    const times = games.filter((g) => g.shanghai).length;
    return times > 0 ? `Shanghai: ${times} ${times === 1 ? "time" : "times"}` : null;
  }
  // As long as all of them were at random the number says how good somebody is.
  if (kind === "doubles" && games.some((g) => g.weakest))
    return "These are mostly your weaker doubles, so expect a lower number here. Your doubles one by one are below.";
  return null;
}

/**
 * Bars drawn from a zero line, in percent of the chart's height: positive values go up from it, negative
 * ones (a Bob's 27 score below 0) down, so a bar's length is its value whatever the others are.
 */
export function barGeometry(values: readonly number[]): { zero: number; bars: { top: number; height: number }[] } {
  const hi = Math.max(0, ...values);
  const lo = Math.min(0, ...values);
  const span = hi - lo || 1;
  // With nothing below zero the line is at the bottom, also when every value is 0 (all misses is a result).
  const zero = lo === 0 ? 100 : (hi / span) * 100;
  return {
    zero,
    bars: values.map((v) => ({ top: v >= 0 ? zero - (v / span) * 100 : zero, height: (Math.abs(v) / span) * 100 })),
  };
}

/** A game's result, not a rate for each dart. */
const ONE_RESULT: readonly HistoryKind[] = [
  ...(["bobs27", "checkout", "checkout-turns", "121", "high-score", "halve-it"] as const),
];

function dayValue(kind: HistoryKind, games: HistoryEntry[]): number {
  if (ONE_RESULT.includes(kind)) return games.reduce((a, g) => a + g.value, 0) / games.length;
  const darts = games.reduce((a, g) => a + g.darts, 0);
  return darts ? games.reduce((a, g) => a + g.value * g.darts, 0) / darts : 0;
}

/** Fewest darts at a double before it is shaded by its hit rate, and can be called best or weakest. */
export const MIN_DOUBLE_DARTS = 5;

/** The best and the weakest double with enough darts, or null when fewer than two have that many. */
export function doublesExtremes(
  doubles: Partial<Record<Segment, DoubleRecord>>,
): { best: Segment; weakest: Segment } | null {
  const rated = DOUBLES.filter((d) => (doubles[d]?.attempts ?? 0) >= MIN_DOUBLE_DARTS).map((d) => ({
    d,
    rate: doubles[d]!.hits / doubles[d]!.attempts,
  }));
  if (rated.length < 2) return null;
  // Ties: the one with more darts behind it.
  const darts = (d: Segment) => doubles[d]!.attempts;
  const best = rated.reduce((a, b) => (b.rate > a.rate || (b.rate === a.rate && darts(b.d) > darts(a.d)) ? b : a));
  const weakest = rated.reduce((a, b) => (b.rate < a.rate || (b.rate === a.rate && darts(b.d) > darts(a.d)) ? b : a));
  return best.rate === weakest.rate ? null : { best: best.d, weakest: weakest.d };
}

/** "D16", "Bull". */
export const doubleName = (d: Segment) => (d === "DB" ? "Bull" : d);
