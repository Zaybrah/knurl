import type { DetectedDart, DetectorEvent, FrameDart, FrameResult, PhonePlace } from "./detector-types";
import { areInLine, IN_LINE } from "./in-line";

/** Times are in ms, distances in mm. */
export const TOGETHER = {
  /** Tips that come into view within this of each other belong together: nobody throws two darts so soon. */
  within: 500,
  /** Two real darts can come into view at once, behind an arm. So another one counts too when it is so sure on average, */
  fair: 0.45,
  /** or when it is so sure once. */
  sure: 0.75,
  /** One that was left out and gets so much surer than it was at first is a dart that landed there. */
  surer: 0.1,
  /** One that was never counted and is gone for so long leaves nothing out any more. */
  alive: 1000,
  /** A tip so close to where one was is that one. */
  near: 10,
  /** After this long without it, a tip in that place is new. */
  gone: 5000,
  /**
   * One that was left out and seen so shortly before the end of a turn is still in the board: it can be missed in a look. A
   * false one goes with its dart, and a turn only ends half a second after that.
   */
  stays: 300,
  /** The board was out of view for this long, or nobody looked for `pause`: several darts can have landed meanwhile. */
  lost: 500,
  pause: 2000,
  /** Then nothing is left out for this long. */
  exempt: 1000,
  /** A phone that needs longer than this for a look sees real darts together too often: there the rule does nothing. */
  slow: 250,
  /** Of so many gaps between looks, the middle one says how slow it is. */
  gaps: 15,
};

/** A tip that doesn't count, because `instead` came into view with it. Without `instead` it counts after all. */
export interface LeftOut {
  /** Its confidence is the average since it came into view, for at most half a second. */
  dart: Required<DetectedDart>;
  instead?: Required<DetectedDart>;
  /** It lies in line with that one, and isn't sure enough for that. */
  inLine?: true;
}

interface Track {
  /** Where it was first seen. */
  at: FrameDart;
  firstAt: number;
  seenAt: number;
  /** In its first half second: the looks, the sum of how sure it was in them, and the surest. */
  looks: number;
  sum: number;
  best: number;
  mean: number;
  /** The surest ever. */
  top: number;
  settled: boolean;
  counted: boolean;
  /** What counts instead of it. */
  by: Track | null;
  /** It came when several darts can have landed unseen. */
  free: boolean;
  /** The host was told that it is left out. */
  told: boolean;
  /** It is left out because it lies in line with `by`. */
  inLine: boolean;
  /** For how long it wasn't seen while the board was. */
  away: number;
}

/**
 * Of the tips that come into view together, only the surest counts: the others are nearly always the same dart again, or
 * its shadow. It sits between the model and the TurnTracker, which still hears of the others as tips that don't count.
 * Which one is the surest goes by the average so far, because the first look can be smeared. What was counted stays
 * counted, and a dart that comes alone waits for nothing.
 */
export class Together {
  private readonly o: typeof TOGETHER;
  private tracks: Track[] = [];
  private lastAt: number | null = null;
  private lostAt: number | null = null;
  /** When the board was last back in view after a while. */
  private clearAt: number | null = null;
  private gaps: number[] = [];
  private phone: PhonePlace | null = null;
  /** A person changed something in this visit, so nothing new is left out for lying in line. What was, stays so. */
  private isTouched = false;

  constructor(
    limits: Partial<typeof TOGETHER> = {},
    private readonly line: typeof IN_LINE = IN_LINE,
  ) {
    this.o = { ...TOGETHER, ...limits };
  }

  /** `at`: when the frame was made, in ms on any clock. `changes`: what is left out from now on, or counts after all. */
  look(frame: FrameResult, at: number): { frame: FrameResult; changes: LeftOut[] } {
    if (!frame.boardFound) {
      this.lostAt ??= at;
      return { frame, changes: [] };
    }
    this.phone = frame.phone ?? null;
    this.follow(at);
    const tracks = this.match(frame.darts, at);
    this.decide(at);

    const works = middle(this.gaps) <= this.o.slow;
    const isOut = (i: number) => works && tracks[i]!.by !== null && !this.isSureNow(tracks[i]!, frame.darts[i]!);
    const changes: LeftOut[] = [];
    frame.darts.forEach((tip, i) => {
      const track = tracks[i]!;
      if (isOut(i) === track.told) return;
      track.told = !track.told;
      changes.push({
        dart: dartOf(tip, track.mean),
        ...(track.told && { instead: dartOf(track.by!.at, track.by!.mean) }),
        ...(track.told && track.inLine && { inLine: true as const }),
      });
    });
    const out = frame.darts.filter((_, i) => isOut(i));
    if (out.length === 0) return { frame, changes };
    const darts = frame.darts.filter((_, i) => !isOut(i));
    const stillIn = tracks.some((k, i) => k.inLine && isOut(i));
    const seen = {
      ...frame,
      darts,
      others: [...(frame.others ?? []), ...out],
      ...(stillIn && { stillIn: true as const }),
    };
    return { frame: seen, changes };
  }

  /** In line with another one it needs to be sure in each look, for as many looks as the TurnTracker wants. */
  private isSureNow(k: Track, tip: FrameDart): boolean {
    return k.inLine && k.settled && tip.confidence >= this.line.fair;
  }

  /** A person changed something in the visit that is on now. */
  touched(): void {
    this.isTouched = true;
  }

  /** A person ended the visit. */
  visitOver(): void {
    this.isTouched = false;
  }

  /**
   * What the TurnTracker made of that frame. When a turn ended: what was left out in it and is still in the board. That may
   * not count for the next player.
   */
  heard(events: readonly DetectorEvent[]): FrameDart[] {
    const stay: FrameDart[] = [];
    for (const e of events) {
      if (e.type === "takeout") {
        stay.push(...this.tracks.filter((k) => k.told && this.lastAt! - k.seenAt <= this.o.stays).map((k) => k.at));
        this.tracks = [];
        this.isTouched = false;
      }
      if (e.type !== "dart") continue;
      if (e.newVisit) this.isTouched = false;
      for (const k of this.tracks) if ((k.inLine ? !k.told : !k.by) && this.isNear(k, e.dart)) k.counted = true;
    }
    return stay;
  }

  /** A person says that this was never a dart. What was left out because of it gets its chance. */
  noDart(dart: DetectedDart): void {
    const [nearest] = this.tracks
      .filter((k) => k.counted && this.isNear(k, dart))
      .sort((a, b) => away(a.at, dart) - away(b.at, dart));
    this.tracks = this.tracks.filter((k) => k !== nearest);
  }

  private isNear(k: Track, dart: DetectedDart): boolean {
    return away(k.at, dart) <= this.o.near;
  }

  private follow(at: number): void {
    const { o } = this;
    const pause = this.lastAt === null ? Infinity : at - this.lastAt;
    const wasHidden = this.lostAt !== null && at - this.lostAt >= o.lost;
    if (pause > o.pause || wasHidden) this.clearAt = at;
    else if (this.lostAt === null) this.gaps = [...this.gaps, pause].slice(-o.gaps);
    if (this.lostAt === null && this.lastAt !== null) for (const k of this.tracks) k.away += pause;
    this.lastAt = at;
    this.lostAt = null;
    this.tracks = this.tracks.filter((k) => at - k.seenAt < o.gone);
  }

  /** The track of each tip, the nearest pairs first. */
  private match(tips: FrameDart[], at: number): Track[] {
    const { o } = this;
    const of = new Map<number, Track>();
    const taken = new Set<Track>();
    const pairs = tips
      .flatMap((tip, i) => this.tracks.map((k) => ({ mm: away(k.at, { x: tip.boardX, y: tip.boardY }), i, k })))
      .filter((p) => p.mm <= o.near)
      .sort((a, b) => a.mm - b.mm);
    for (const { i, k } of pairs) {
      if (of.has(i) || taken.has(k)) continue;
      of.set(i, k);
      taken.add(k);
    }
    for (const k of this.tracks) if (!k.settled) k.looks++;
    return tips.map((tip, i) => {
      let track = of.get(i);
      if (track?.by && !track.inLine && track.settled && tip.confidence >= track.best + o.surer) {
        const landed = track;
        this.tracks = this.tracks.filter((k) => k !== landed);
        track = this.begin(tip, at, landed.told);
      }
      track ??= this.begin(tip, at);
      track.seenAt = at;
      track.away = 0;
      track.top = Math.max(track.top, tip.confidence);
      if (!track.settled) {
        track.sum += tip.confidence;
        track.best = track.top;
      }
      return track;
    });
  }

  private begin(tip: FrameDart, at: number, told = false): Track {
    const free = this.clearAt !== null && at - this.clearAt < this.o.exempt;
    const track: Track = {
      ...{ at: tip, firstAt: at, seenAt: at, looks: 1, sum: 0, best: 0, mean: 0, top: 0 },
      ...{ settled: false, counted: false, by: null, free, told, inLine: false, away: 0 },
    };
    this.tracks.push(track);
    return track;
  }

  private areTogether(a: Track, b: Track): boolean {
    return a !== b && !a.free && !b.free && Math.abs(a.firstAt - b.firstAt) <= this.o.within;
  }

  private decide(at: number): void {
    const { o } = this;
    for (const k of this.tracks) {
      if (k.settled) continue;
      k.mean = this.meanOf(k);
      if (at - k.firstAt >= o.within) k.settled = true;
    }
    const ranked = this.tracks
      .filter((k) => k.counted || at - k.seenAt < o.alive)
      .sort((a, b) => Number(b.counted) - Number(a.counted) || b.mean - a.mean || a.firstAt - b.firstAt);
    const counts: Track[] = [];
    for (const k of ranked) {
      const surer = counts.find((c) => this.isOneDart(c, k));
      const isSure = surer
        ? k.best >= this.line.sure || (k.settled && k.mean >= this.line.fair)
        : k.top >= o.sure || (k.settled && k.mean >= o.fair);
      const isDart = k.counted || k.free || isSure;
      k.by = isDart ? null : (surer ?? counts.find((c) => this.areTogether(c, k)) ?? null);
      k.inLine = k.by !== null && k.by === surer;
      if (!k.by) counts.push(k);
    }
  }

  /** Whether `k` can be the barrel of `surer`, or what the model sees past its point. */
  private isOneDart(surer: Track, k: Track): boolean {
    if (this.isTouched && !k.inLine) return false;
    if (surer.mean <= k.mean || surer.away >= this.line.left || !this.areTogether(surer, k)) return false;
    return areInLine(this.phone, surer.at, k.at, this.line);
  }

  /** Over the looks since the first of those that came together, so that one seen in a single look isn't the surest. */
  private meanOf(k: Track): number {
    const first = Math.min(k.firstAt, ...this.tracks.filter((b) => this.areTogether(b, k)).map((b) => b.firstAt));
    const missed = Math.round((k.firstAt - first) / (middle(this.gaps) || 100));
    return k.sum / (k.looks + missed);
  }
}

const middle = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const dartOf = ({ boardX: x, boardY: y, segment }: FrameDart, confidence: number) => ({ segment, x, y, confidence });
/** Infinity for a dart without a place. */
const away = ({ boardX, boardY }: FrameDart, { x, y }: Pick<DetectedDart, "x" | "y">) =>
  x === undefined || y === undefined ? Infinity : Math.hypot(boardX - x, boardY - y);
