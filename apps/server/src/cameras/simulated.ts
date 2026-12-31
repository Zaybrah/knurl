/** Test helpers: cameras that watch the same thrown darts, each with its own errors and delay. */
import { TurnTracker } from "@knurl/protocol/detector";
import { segmentAt, type Segment } from "@knurl/rules";
import { gapMm, type Sighting } from "./sighting";
import type { MergeRules } from "./rules";
import { VisitMerge, type MergeResult } from "./visit-merge";

export interface Thrown {
  x: number;
  y: number;
  /** When it lands, in ms. */
  at: number;
}

/** How a camera reads one dart: null when it never sees it. */
export type Reading = { dx: number; dy: number; confidence: number } | null;

/** A flight or barrel read as a dart. */
export interface FalseTip {
  x: number;
  y: number;
  confidence: number;
  from: number;
  to: number;
}

export interface SimulatedCamera {
  id: string;
  frameMs: number;
  /** From the frame to the server. */
  delayMs: number;
  /** One per thrown dart. */
  readings: Reading[];
  falseTips?: FalseTip[];
  /** Times without the board in view, or without a connection. */
  blind?: { from: number; to: number }[];
}

export interface Report {
  camera: string;
  sighting: Sighting;
}

const visible = (c: SimulatedCamera, t: number) => !(c.blind ?? []).some((b) => t >= b.from && t < b.to);

/** What a camera sends during a visit: its frames go through the real TurnTracker. */
export function reportsOf(
  c: SimulatedCamera,
  darts: Thrown[],
  until: number,
  jitter = () => 0,
  /** How many darts it reports in the visit at most. */
  most = 3,
): Report[] {
  const tracker = new TurnTracker({ maxDartsPerTurn: most });
  const out: Report[] = [];
  // The page was open before the visit, and saw the empty board.
  for (let i = 0; i < 10; i++) tracker.update({ boardFound: true, darts: [] });
  for (let t = 0; t <= until; t += c.frameMs) {
    const boardFound = visible(c, t);
    const tips = [
      ...darts.flatMap((d, i) => {
        const r = c.readings[i];
        return r && d.at <= t ? [{ x: d.x + r.dx, y: d.y + r.dy, confidence: r.confidence }] : [];
      }),
      ...(c.falseTips ?? []).filter((f) => f.from <= t && t < f.to),
    ]
      .map((p) => ({ boardX: p.x + jitter() * 0.3, boardY: p.y + jitter() * 0.3, confidence: p.confidence }))
      // As the detector does: the strongest.
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, most)
      .map((p) => ({ ...p, segment: segmentAt(p.boardX, p.boardY) }));
    for (const e of tracker.update({ boardFound, darts: tips })) {
      if (e.type !== "dart") continue;
      const { x, y, segment, confidence } = e.dart;
      const sighting: Sighting = { segment: segment as Segment, x: x!, y: y!, at: t + c.delayMs };
      out.push({ camera: c.id, sighting: { ...sighting, ...(confidence !== undefined && { confidence }) } });
    }
  }
  return out;
}

/** Plays the reports of several cameras into one visit, in the order they arrive. */
export function play(cameras: SimulatedCamera[], reports: Report[], rules: MergeRules) {
  const merge = new VisitMerge(rules);
  const results: MergeResult[] = [];
  /** The darts as the hub would have them, from the changes alone. */
  const score: Sighting[] = [];
  for (const { camera, sighting } of [...reports].sort((a, b) => a.sighting.at - b.sighting.at)) {
    const watching = cameras.some((c) => c.id !== camera && visible(c, sighting.at));
    const result = merge.report(camera, sighting, { othersWatching: watching });
    results.push(result);
    for (const change of result.changes) {
      if (change.type === "add") score.push(change.dart);
      else score[change.index] = change.dart;
    }
  }
  return { merge, results, score };
}

/** Pairs what was thrown with what was counted, nearest first: for each dart found, its index in the score. */
export function pairUp(score: readonly Sighting[], thrown: Thrown[], withinMm: number): Map<number, number> {
  const pairs = thrown
    .flatMap((d, i) => score.map((s, j) => ({ i, j, mm: gapMm(d, s) ?? Infinity })))
    .filter((p) => p.mm <= withinMm)
    .sort((a, b) => a.mm - b.mm);
  const dartOf = new Map<number, number>();
  const used = new Set<number>();
  for (const { i, j } of pairs) {
    if (dartOf.has(i) || used.has(j)) continue;
    dartOf.set(i, j);
    used.add(j);
  }
  return dartOf;
}

/** How many darts are missed, extra, or in the wrong segment. */
export function errors(score: readonly Sighting[], thrown: Thrown[], withinMm = 15) {
  const dartOf = pairUp(score, thrown, withinMm);
  const wrong = [...dartOf].filter(([i, j]) => segmentAt(thrown[i]!.x, thrown[i]!.y) !== score[j]!.segment).length;
  return { missed: thrown.length - dartOf.size, extra: score.length - dartOf.size, wrong };
}
