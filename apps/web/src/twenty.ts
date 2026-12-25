import { slantOf, type Point, type TwentyCheck } from "@knurl/detector-onnx";
import { boardShift } from "./boardShift";
import type { FrameSize } from "./cameraPicture";

/** The board has moved in the picture when a point is this far from where it was, in mm on the board. */
const MOVED_MM = 10;
/** It stands still when it moved less than this between two looks. The points tremble by less. */
const STILL_MM = 5;
/** So many looks in a row somewhere else: one is a mistake. */
const MOVED_LOOKS = 2;
/** So long it has to stand still in another place. An arm in front of it moves some points, and they go back. */
const REST_MS = 1000;
/** After this long it isn't waited for any more: a small board in the picture can tremble all the time. */
const RESTLESS_MS = 4000;
/** While it doubts it looks again this often. More would leave too few looks for the camera on the TV. */
const AGAIN_MS = 3000;
/** One look without the board is only a miss. */
const LOST_MS = 1000;
/** Half a number, in degrees. */
const HALF_NUMBER = 9;
/** When nothing counted for this long, a dart that is new can be another player's: see OLD_GONE_MS of the TurnTracker. */
const LONG_MS = 5000;
/**
 * The same when it saw no board for this long. Longer, because somebody in front of it hides darts of this turn too: in
 * less time nobody takes the darts out, walks back and lets the next player throw.
 */
const UNSEEN_MS = 10_000;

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
 * How it goes on after looks that didn't count. "on": as if they weren't there. "gap": with the darts it had, but what is
 * new can be anyone's. "again": from the beginning, and the rest of this turn is up to people.
 */
export type GoesOn = "on" | "gap" | "again";

/**
 * Whether the camera may count: only when it is sure which number is the 20. The model takes other wires for it when the
 * board is turned in the picture, and then every score is wrong. It is checked at the start, and again once the board
 * stands still somewhere else in the picture. Until then the looks aren't given to what counts the darts, so a dart is
 * only seen a little later. In its old place the board has the same numbers, and it goes on where it was. A person is
 * never overruled: what someone says is the 20 stays so, for as long as the page is open and the board stays there.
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
  /** The last look with a board. */
  private last: BoardPlace | null = null;
  private seenAt = -Infinity;
  /** Looks in a row somewhere else. */
  private moved = 0;
  private movingSince: number | null = null;
  /** Where it stands still, and since when. */
  private rest: { place: BoardPlace; since: number } | null = null;
  /** Whether the checks in this place agreed. */
  private rounds: boolean[] = [];
  private checkedAt = -Infinity;
  private checkedPlace: BoardPlace | null = null;
  /** What had happened when it began to doubt. */
  private before: string | null = null;
  /** Since when no look with a board has counted. */
  private waitingSince: number | null = null;
  /** When a look with a board last counted. */
  private countedAt: number | null = null;
  private goes: GoesOn = "on";

  /**
   * `happened`: something else after each thing that happens in the game, also when the score is the same again. Null while
   * this phone may not have heard of it.
   */
  constructor(
    private readonly note: (what: TwentyNote) => void = () => undefined,
    private readonly happened: () => string | null = () => null,
  ) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): TwentyState => this.state;

  /** Where the board is now, for what people see of it. */
  place(): BoardPlace | null {
    return this.last;
  }

  /** The camera starts, and knows nothing yet but what a person said. */
  cameraStarts(): void {
    this.sure = this.said;
    this.last = this.movingSince = this.rest = this.checkedPlace = this.waitingSince = this.countedAt = null;
    this.moved = 0;
    this.spun = false;
    this.rounds = [];
    this.seenAt = -Infinity;
    this.goes = "on";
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
    if (slant === null) return "counts";
    const now: BoardPlace = { points: calibration.map(({ x, y }) => ({ x, y })), frame, slant };
    const before = this.last;
    this.last = now;
    this.waitingSince ??= at;
    if (!before || !this.rest || shift(now, before) > STILL_MM || shift(now, this.rest.place) > MOVED_MM)
      this.rest = { place: now, since: at };
    const rests = at - this.rest.since >= REST_MS;

    if (this.sure) {
      // Not when the board turned meanwhile: a phone on its side can see it in the same place, with other numbers.
      if (!this.spun && isIn(now, this.sure)) {
        if (this.state.doubts || this.movingSince !== null) this.becomeSure(this.sure);
        this.moved = 0;
        return this.counts(at);
      }
      if (++this.moved >= MOVED_LOOKS || this.state.doubts)
        this.spun ||= Math.abs(turn(slant - this.sure.slant)) > HALF_NUMBER;
    }
    if (this.state.doubts) {
      const elsewhere = !this.checkedPlace || !isIn(now, this.checkedPlace);
      const soon = rests && (elsewhere || this.rounds.at(-1) === true);
      return soon || at - this.checkedAt >= AGAIN_MS ? "check" : "waits";
    }
    // At the start: nobody waits for a phone that stands still already.
    if (!this.sure) return "check";
    if (this.moved < MOVED_LOOKS) return "waits";
    if (this.movingSince === null) this.rounds = [];
    this.movingSince ??= at;
    return rests || at - this.movingSince >= RESTLESS_MS ? "check" : "waits";
  }

  /** What two more looks said. Returns whether the look counts now. */
  checked(check: TwentyCheck, at: number): boolean {
    this.checkedAt = at;
    this.checkedPlace = this.last;
    // The board is somewhere else now, so what someone said is over.
    this.said = null;
    this.rounds.push(check.agrees);
    const { rounds } = this;
    // One odd look stops nobody: then it takes two of three. After a doubt it takes two in a row.
    const right = this.state.doubts
      ? rounds.length >= 2 && rounds.slice(-2).every(Boolean)
      : rounds[0] === true || rounds.filter(Boolean).length >= 2;
    if (right) this.becomeSure(this.last!);
    else if (rounds.filter((agrees) => !agrees).length >= 2) this.doubt();
    this.note({ ...check, counts: right });
    if (right) this.counts(at);
    return right;
  }

  /** Someone says that this is the 20, about what they saw: the board can have moved since. */
  answer(place: BoardPlace | null = this.last): void {
    if (!place) return;
    this.note({ slant: place.slant, said: true });
    this.becomeSure(place);
    this.said = place;
  }

  /** How the counting goes on with a look that counts. Asked once for each. */
  goesOn(): GoesOn {
    const { goes } = this;
    this.goes = "on";
    return goes;
  }

  private counts(at: number): "counts" {
    const waited = this.waitingSince !== null && at - this.waitingSince > LONG_MS;
    const unseen = this.countedAt !== null && at - this.countedAt > UNSEEN_MS;
    if ((waited || unseen) && this.goes === "on") this.goes = "gap";
    this.waitingSince = null;
    this.countedAt = at;
    return "counts";
  }

  private becomeSure(place: BoardPlace): void {
    if (this.state.doubts) {
      // In its old place, and nothing happened: then the darts that the camera had are still those of this turn.
      const nothing = this.before !== null && this.before === this.happened();
      this.goes = nothing && this.sure !== null && isIn(place, this.sure) ? "gap" : "again";
    }
    this.sure = place;
    this.spun = false;
    this.moved = 0;
    this.movingSince = null;
    this.rounds = [];
    this.update({ doubts: false });
  }

  private doubt(): void {
    if (this.state.doubts) return;
    this.before = this.happened();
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
const shift = (now: BoardPlace, from: BoardPlace) =>
  now.frame.width === from.frame.width && now.frame.height === from.frame.height
    ? boardShift(now.points, from.points)
    : Infinity;
const isIn = (now: BoardPlace, place: BoardPlace) => shift(now, place) <= MOVED_MM;
