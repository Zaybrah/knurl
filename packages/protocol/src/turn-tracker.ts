import type { DetectorEvent, FrameDart, FrameResult } from "./detector-types";

export interface TurnTrackerOptions {
  /** Frames a new tip must be seen in before it counts as a dart. */
  stableFrames?: number;
  /** Tips closer than this (mm) are the same dart. */
  matchRadiusMm?: number;
  /** Consecutive empty frames (board visible, no tips) that mean the darts were taken out. */
  emptyFramesForTakeout?: number;
  /** Tips below this confidence are ignored. */
  minConfidence?: number;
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

    const next: Candidate[] = [];
    const unmatched = [...this.candidates];
    for (const tip of tips) {
      if (this.near(this.known, tip)) continue;
      if (next.some((n) => dist(n, tip) <= this.o.matchRadiusMm)) continue;
      // Each earlier candidate continues into at most one tip: the nearest one in range.
      let best = -1;
      for (let i = 0; i < unmatched.length; i++) {
        const d = dist(unmatched[i]!, tip);
        if (d <= this.o.matchRadiusMm && (best < 0 || d < dist(unmatched[best]!, tip))) best = i;
      }
      const seen = best >= 0 ? unmatched.splice(best, 1)[0]!.seen + 1 : 1;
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

  private near(points: { x: number; y: number }[], tip: FrameDart): boolean {
    return points.some((p) => dist(p, tip) <= this.o.matchRadiusMm);
  }
}

function dist(a: { x: number; y: number }, b: FrameDart): number {
  return Math.hypot(a.x - b.boardX, a.y - b.boardY);
}
