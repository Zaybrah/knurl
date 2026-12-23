import type { DetectorEvent, FrameDart, FrameResult } from "./detector-types";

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

interface Candidate {
  x: number;
  y: number;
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
  private known: { x: number; y: number }[] = [];
  private candidates: Candidate[] = [];
  private emptyFrames = 0;
  private boardVisible: boolean | null = null;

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

    const tips = frame.darts.filter((d) => d.confidence >= this.o.minConfidence);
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
      if (c.seen >= this.o.stableFrames && this.known.length < this.o.maxDartsPerTurn) {
        this.known.push({ x: c.x, y: c.y });
        events.push({ type: "dart", dart: { segment: c.segment, x: c.x, y: c.y, confidence: c.confidence } });
      } else if (c.seen < this.o.stableFrames) {
        this.candidates.push(c);
      }
    }
    return events;
  }
}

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
