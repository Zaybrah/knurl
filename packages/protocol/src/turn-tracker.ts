import { BOARD } from "@knurl/rules";
import type { DetectorEvent, FrameDart, FrameResult } from "./detector-types";

/**
 * Nobody throws this soon after the start: a tip outside the double ring in one of these frames was there already. Only
 * frames with nothing inside the ring count, because the model sees less in print while there are darts in the board.
 */
const SETTLE_FRAMES = 10;

export interface TurnTrackerOptions {
  /** Frames a new tip must be seen in before it counts as a dart. */
  stableFrames?: number;
  /**
   * How far (mm) a tip may be from a dart's earlier position and still be that dart. Each dart takes at
   * most one tip per frame, so a second tip in range can be another dart (see closeMinConfidence).
   */
  matchRadiusMm?: number;
  /** Consecutive empty frames (board visible, no tips) that mean the darts were taken out. */
  emptyFramesForTakeout?: number;
  /** Tips below this confidence are ignored. */
  minConfidence?: number;
  /**
   * A new tip within matchRadiusMm of a counted dart, or of a stronger new tip, needs this confidence in
   * every one of its stableFrames. Models often report a flight or barrel as a weak second tip there.
   */
  closeMinConfidence?: number;
  maxDartsPerTurn?: number;
}

interface Point {
  x: number;
  y: number;
}

interface Candidate extends Point {
  segment: string;
  confidence: number;
  seen: number;
}

/**
 * Turns per-frame tip positions into dart and takeout events. Pure and synchronous, so any
 * frame-level detector gets the same turn logic.
 */
export class TurnTracker {
  private readonly o: Required<TurnTrackerOptions>;
  private known: Point[] = [];
  /** The darts of this visit that were given to the host. */
  private reported = 0;
  private candidates: Candidate[] = [];
  private emptyFrames = 0;
  private boardVisible: boolean | null = null;
  /**
   * Places outside the double ring where the model sees a tip in something that is part of the board, such as a logo
   * or a number. They don't count as darts, and don't keep the board from being empty.
   */
  private printed: Point[] = [];
  /** Places there where a tip was seen and lost again before it counted. It can still be a dart that is hard to see. */
  private lost: (Point & { unseen: number })[] = [];
  private settling = SETTLE_FRAMES;

  constructor(options: TurnTrackerOptions = {}) {
    // Field by field, so an option passed as undefined keeps its default.
    this.o = {
      stableFrames: options.stableFrames ?? 3,
      matchRadiusMm: options.matchRadiusMm ?? 10,
      emptyFramesForTakeout: options.emptyFramesForTakeout ?? 5,
      minConfidence: options.minConfidence ?? 0.3,
      closeMinConfidence: options.closeMinConfidence ?? 0.65,
      maxDartsPerTurn: options.maxDartsPerTurn ?? 3,
    };
  }

  /** Darts counted in the current turn. */
  get dartsInTurn(): number {
    return this.known.length;
  }

  /** Forget the current turn, for example after a takeout entered by hand. */
  reset(): void {
    this.known = [];
    this.reported = 0;
    this.candidates = [];
    this.emptyFrames = 0;
  }

  update(frame: FrameResult): DetectorEvent[] {
    const events: DetectorEvent[] = [];
    if (frame.boardFound !== this.boardVisible) {
      this.boardVisible = frame.boardFound;
      events.push({ type: "status", status: frame.boardFound ? "ready" : "no-board" });
    }
    if (!frame.boardFound) return events;

    const seen = frame.darts.filter((d) => d.confidence >= this.o.minConfidence);
    this.learnPrinted(seen);
    const tips = seen
      .filter((tip) => !this.isPrinted(tip))
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, this.o.maxDartsPerTurn);
    if (tips.length === 0) {
      this.candidates = [];
      if (this.known.length > 0 && ++this.emptyFrames >= this.o.emptyFramesForTakeout) {
        this.reset();
        events.push({ type: "takeout" });
      }
      return events;
    }
    this.emptyFrames = 0;

    // Counted darts keep the position they were counted at: following their tip would let a new dart
    // that hides an old one take its place.
    const tracks = [...this.known, ...this.candidates];
    const match = matchTips(tips, tracks, this.known.length, this.o.matchRadiusMm);
    const fresh = tips
      .map((tip, i) => ({ tip, track: match[i]! }))
      .filter(({ track }) => track < 0 || track >= this.known.length)
      .sort((a, b) => b.tip.confidence - a.tip.confidence);
    const next: Candidate[] = [];
    for (const { tip, track } of fresh) {
      const close = [...this.known, ...next].some((p) => dist(p, tip) <= this.o.matchRadiusMm);
      if (close && tip.confidence < this.o.closeMinConfidence) continue;
      const seen = track >= 0 ? this.candidates[track - this.known.length]!.seen + 1 : 1;
      next.push({ x: tip.boardX, y: tip.boardY, segment: tip.segment, confidence: tip.confidence, seen });
    }
    this.candidates = [];
    for (const c of next) {
      if (c.seen < this.o.stableFrames) {
        this.candidates.push(c);
        continue;
      }
      if (this.known.length >= this.o.maxDartsPerTurn && !isOutside(c)) this.missesWerePrint();
      if (this.known.length >= this.o.maxDartsPerTurn) continue;
      this.known.push({ x: c.x, y: c.y });
      if (this.reported >= this.o.maxDartsPerTurn) continue;
      this.reported++;
      events.push({ type: "dart", dart: { segment: c.segment, x: c.x, y: c.y, confidence: c.confidence } });
    }
    return events;
  }

  /**
   * What is outside the double ring before anyone can have thrown is part of the board, and so is what shows up there
   * and then stays away for as long as darts that were taken out: a dart that is hard to see comes back sooner. Not
   * next to a dart, where it can be that dart's own flight.
   */
  private learnPrinted(seen: FrameDart[]): void {
    const near = (p: Point, points: Point[]) => points.some((q) => apart(p, q) <= this.o.matchRadiusMm);
    const tips = seen.map((t) => ({ x: t.boardX, y: t.boardY }));
    const darts = [...this.known, ...tips.filter((t) => !isOutside(t))];
    this.lost = [
      ...this.lost,
      ...this.candidates.filter((c) => isOutside(c) && !near(c, this.lost)).map(({ x, y }) => ({ x, y, unseen: 0 })),
    ]
      .filter((l) => !near(l, tips))
      .map((l) => ({ ...l, unseen: l.unseen + 1 }));
    const gone = this.lost.filter((l) => l.unseen >= this.o.emptyFramesForTakeout);
    this.lost = this.lost.filter((l) => !gone.includes(l));
    for (const { x, y } of this.settling > 0 ? [...gone, ...tips] : gone)
      if (isOutside({ x, y }) && !near({ x, y }, [...darts, ...this.printed])) this.printed.push({ x, y });
    if (this.settling > 0 && tips.every(isOutside)) this.settling--;
  }

  /**
   * There is one dart too many: then what counted as a miss was print, seen for the first time after the start. This
   * visit stays as it was reported, but it ends when the real darts are out, and the next one is right.
   */
  private missesWerePrint(): void {
    this.printed.push(...this.known.filter(isOutside));
    this.known = this.known.filter((k) => !isOutside(k));
  }

  /** A counted dart can be measured a little further out later on: a tip nearer to it than to the print is the dart. */
  private isPrinted({ boardX: x, boardY: y }: FrameDart): boolean {
    const nearest = (points: Point[]) => Math.min(...points.map((p) => apart(p, { x, y })));
    const away = nearest(this.printed);
    return isOutside({ x, y }) && away <= this.o.matchRadiusMm && away < nearest(this.known);
  }
}

const isOutside = ({ x, y }: Point) => Math.hypot(x, y) > BOARD.doubleOuter;
const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Pairs tips with tracks (counted darts first, then candidates) one to one, within the radius. It pairs
 * as many counted darts as possible, then as many candidates, then picks the smallest total distance.
 * Returns the track index per tip, or -1 for a new tip.
 */
function matchTips(tips: FrameDart[], tracks: { x: number; y: number }[], known: number, radius: number): number[] {
  // One more candidate outweighs any total distance, and one more counted dart any number of candidates.
  const candidateWeight = (tips.length + 1) * (radius + 1);
  const knownWeight = (tips.length + 1) * candidateWeight;
  const cost = tips.map((tip) =>
    tracks.map((t, j) => {
      const d = dist(t, tip);
      return d <= radius ? d - (j < known ? knownWeight : candidateWeight) : 0;
    }),
  );
  return assign(cost, tracks.length).map((j, i) => (j < tracks.length && cost[i]![j]! < 0 ? j : -1));
}

/**
 * Hungarian algorithm: the column for each row that gives the lowest total cost. Every row can also stay
 * unpaired at cost 0, which returns a column index of `columns` or higher.
 */
function assign(cost: number[][], columns: number): number[] {
  const rows = cost.length;
  const width = columns + rows;
  const at = (i: number, j: number) => (j <= columns ? cost[i - 1]![j - 1]! : 0);
  // 1-based, with 0 for "none", as in the usual formulation with row and column potentials.
  const u = new Array<number>(rows + 1).fill(0);
  const v = new Array<number>(width + 1).fill(0);
  const rowOf = new Array<number>(width + 1).fill(0);
  for (let i = 1; i <= rows; i++) {
    const min = new Array<number>(width + 1).fill(Infinity);
    const used = new Array<boolean>(width + 1).fill(false);
    const previous = new Array<number>(width + 1).fill(0);
    let j0 = 0;
    rowOf[0] = i;
    do {
      used[j0] = true;
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= width; j++) {
        if (used[j]) continue;
        const reduced = at(rowOf[j0]!, j) - u[rowOf[j0]!]! - v[j]!;
        if (reduced < min[j]!) {
          min[j] = reduced;
          previous[j] = j0;
        }
        if (min[j]! < delta) {
          delta = min[j]!;
          j1 = j;
        }
      }
      for (let j = 0; j <= width; j++) {
        if (used[j]) {
          u[rowOf[j]!]! += delta;
          v[j]! -= delta;
        } else min[j]! -= delta;
      }
      j0 = j1;
    } while (rowOf[j0] !== 0);
    while (j0 !== 0) {
      rowOf[j0] = rowOf[previous[j0]!]!;
      j0 = previous[j0]!;
    }
  }
  const result = new Array<number>(rows).fill(width);
  for (let j = 1; j <= width; j++) if (rowOf[j]) result[rowOf[j]! - 1] = j - 1;
  return result;
}

function dist(a: { x: number; y: number }, b: FrameDart): number {
  return Math.hypot(a.x - b.boardX, a.y - b.boardY);
}
