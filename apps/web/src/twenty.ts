import { slantOf, type Point, type TwentyCheck } from "@knurl/detector-onnx";
import { boardShift } from "./boardShift";
import type { FrameSize } from "./cameraPicture";

/** The board has moved in the picture when a point is this far from where it was, in mm on the board. */
const MOVED_MM = 10;
/** It stands still when it moved less than this between two looks. The points tremble by less. */
const STILL_MM = 5;
/** So many looks in a row somewhere else: one is a mistake. */
const MOVED_LOOKS = 2;
/** After this long it isn't waited for any more: a small board in the picture can tremble all the time. */
const RESTLESS_MS = 2000;
/** While it doubts it looks again this often. More would leave too few looks for the camera on the TV. */
const AGAIN_MS = 3000;
/** One look without the board is only a miss. */
const LOST_MS = 1000;
/** Half a number, in degrees. Beyond that it's another number that someone said is the 20. */
const HALF_NUMBER = 9;

/** Where the board is in one look. */
export interface BoardPlace {
  /** The four calibration points, in the pixels of the picture. */
  points: Point[];
  frame: FrameSize;
  /** How far the 20 is from the top of the picture, in degrees. */
  slant: number;
}

interface Look {
  boardFound: boolean;
  calibration: Point[];
  frame: FrameSize;
}

export interface TwentyState {
  /** It isn't sure where the 20 is, so nothing counts. */
  doubts: boolean;
  /** The board is in the picture. */
  sees: boolean;
}

/** For the camera log: what a check found, or that a person said that this is the 20. */
export type TwentyNote = (TwentyCheck & { counts: boolean }) | { slant: number; said: true };

/**
 * Whether the camera may count: only when it is sure which number is the 20. The model takes other wires for it when the
 * board is turned in the picture, and then every score is wrong. It is checked at the start, and again once the board
 * has moved. Until then the looks aren't given to what counts the darts, so a dart is only seen a little later. A person
 * is never overruled: what someone says is the 20 stays so, for as long as that part of the board stays where it is.
 */
export class Twenty {
  private state: TwentyState = { doubts: false, sees: false };
  private readonly listeners = new Set<() => void>();
  /** Where the board was when the camera was last sure. Null until then. */
  private sure: BoardPlace | null = null;
  /** The board was seen turned by more than half a number since then. */
  private spun = false;
  /** Where a person said that it is the 20. */
  private said: BoardPlace | null = null;
  private away = 0;
  /** The last look with a board. */
  private last: BoardPlace | null = null;
  private seenAt = -Infinity;
  private moved = 0;
  /** Since when it has been moving. */
  private movingSince: number | null = null;
  /** Whether the checks since then agreed. */
  private rounds: boolean[] = [];
  private checkedAt = -Infinity;
  private checkedPlace: BoardPlace | null = null;
  private fresh = false;

  constructor(private readonly note: (what: TwentyNote) => void = () => undefined) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): TwentyState => this.state;

  /** Where the board is now, for what people see of it. */
  place(): BoardPlace | null {
    return this.last;
  }

  /** The camera starts. What a person said stays, for as long as the page is open. */
  restart(): void {
    this.sure = this.last = this.movingSince = this.checkedPlace = null;
    this.moved = this.away = 0;
    this.spun = false;
    this.rounds = [];
    this.seenAt = -Infinity;
    this.fresh = false;
    this.update({ doubts: false, sees: false });
  }

  /**
   * What to do with a look: "counts", "waits", or "check" to look again at the same picture (see `checked`). A look
   * without a board counts: it says nothing about numbers.
   */
  look({ boardFound, calibration, frame }: Look, at: number): "counts" | "waits" | "check" {
    const slant = boardFound ? slantOf(calibration) : null;
    if (slant !== null) this.seenAt = at;
    this.update({ sees: at - this.seenAt < LOST_MS });
    const before = this.last;
    if (slant === null) return "counts";
    const now: BoardPlace = { points: calibration.map(({ x, y }) => ({ x, y })), frame, slant };
    this.last = now;
    if (this.isSaid(now)) {
      this.becomeSure(now);
      return "counts";
    }
    const still = !before || shift(now, before) <= STILL_MM;
    if (this.sure && !this.spun && shift(now, this.sure) <= MOVED_MM) {
      // In the same place it has the same numbers, for example after somebody was in front of it. Not when the board
      // turned meanwhile: a phone on its side can see it in the same place, with other numbers.
      if (this.state.doubts || this.movingSince !== null) this.becomeSure(this.sure);
      this.moved = 0;
      return "counts";
    }
    if (this.sure && !this.state.doubts) {
      // Its numbers can be others already.
      if (++this.moved < MOVED_LOOKS) return "waits";
      if (Math.abs(turn(slant - this.sure.slant)) > HALF_NUMBER) this.spun = true;
      if (this.movingSince === null) this.rounds = [];
      this.movingSince ??= at;
      return still || at - this.movingSince >= RESTLESS_MS ? "check" : "waits";
    }
    if (!this.state.doubts) return "check";
    const elsewhere = !this.checkedPlace || shift(now, this.checkedPlace) > MOVED_MM;
    const soon = still && (elsewhere || this.rounds.at(-1) === true);
    return soon || at - this.checkedAt >= AGAIN_MS ? "check" : "waits";
  }

  /** What two more looks said. Returns whether the look counts now. */
  checked(check: TwentyCheck, at: number): boolean {
    this.checkedAt = at;
    this.checkedPlace = this.last;
    this.rounds.push(check.agrees);
    const { rounds } = this;
    // One odd look stops nobody: then it takes two of three. After a doubt it takes two in a row.
    const right = this.state.doubts
      ? rounds.length >= 2 && rounds.slice(-2).every(Boolean)
      : rounds[0] || rounds.filter(Boolean).length >= 2;
    if (right) this.becomeSure(this.last!);
    else if (rounds.filter((agrees) => !agrees).length >= 2) this.doubt();
    this.note({ ...check, counts: right === true });
    return right === true;
  }

  /** Someone says that this is the 20. */
  answer(): void {
    if (!this.last) return;
    this.said = this.last;
    this.away = 0;
    this.note({ slant: this.last.slant, said: true });
    this.becomeSure(this.last);
  }

  /** Whether everything begins again with this look: it was in doubt, and people may have entered the darts meanwhile. */
  startsAgain(): boolean {
    const { fresh } = this;
    this.fresh = false;
    return fresh;
  }

  private isSaid(now: BoardPlace): boolean {
    if (!this.said) return false;
    const near = sameFrame(now, this.said) && Math.abs(turn(now.slant - this.said.slant)) <= HALF_NUMBER;
    this.away = near ? 0 : this.away + 1;
    if (this.away >= MOVED_LOOKS) this.said = null;
    return near;
  }

  private becomeSure(place: BoardPlace): void {
    if (this.state.doubts) this.fresh = true;
    this.sure = place;
    this.spun = false;
    this.moved = 0;
    this.movingSince = null;
    this.rounds = [];
    this.update({ doubts: false });
  }

  private doubt(): void {
    if (this.state.doubts) return;
    this.movingSince = null;
    this.moved = 0;
    this.rounds = [];
    this.update({ doubts: true });
  }

  private update(next: Partial<TwentyState>): void {
    const state = { ...this.state, ...next };
    if (state.doubts === this.state.doubts && state.sees === this.state.sees) return;
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}

const turn = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180;
const sameFrame = (a: BoardPlace, b: BoardPlace) =>
  a.frame.width === b.frame.width && a.frame.height === b.frame.height;
const shift = (now: BoardPlace, from: BoardPlace) =>
  sameFrame(now, from) ? boardShift(now.points, from.points) : Infinity;
