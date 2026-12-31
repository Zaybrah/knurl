import { slantOf, type Point, type TwentyCheck } from "@knurl/detector-onnx";
import { boardShift, pointShifts } from "./boardShift";
import type { FrameSize } from "./cameraPicture";
import type { CheckProblem } from "./extraCheck";
import { isAsThen, isWhere, keepable, KEEPS_NOTHING, type Keeps, type KeptTwenty } from "./keptTwenty";

/** The board has moved in the picture when a point is this far from where it was, in mm on the board. */
const MOVED_MM = 10;
/**
 * What a person read stays true until a point is this far from where it was: a bump doesn't change a number. It is a bit
 * more than half a number at the double ring, or 10 degrees. With another number at the top the points jump further.
 */
const DENIED_MM = 30;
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
/** After it has doubted for this long it looks less often: then nobody is busy with the phone. */
const LONG_DOUBT_MS = 60_000;
const AGAIN_LATER_MS = 60_000;
/** So long the page waits for a check that can't be done yet, before it asks. */
const WAIT_MS = 10_000;
/** One look without the board is only a miss. */
const LOST_MS = 1000;
/** Half a number, in degrees. */
const HALF_NUMBER = 9;
/** When nothing counted for this long, a dart that is new can be another player's: see OLD_GONE_MS of the TurnTracker. */
const LONG_MS = 5000;

/**
 * A phone on a stand can sag, very slowly: 1 mm a minute on the first real evening. So while the board stays in view, the
 * place where it counts goes along, at most so far a minute. Somebody who moves the phone, however slowly, is far faster.
 */
const FOLLOW_MM = 5;
/** What it looked away counts for no more than this. */
const FOLLOW_MS = 1000;
/** After this much it is checked again, beside the counting. */
const BESIDE_MM = 10;
/** When that couldn't say, it is tried again after this long. */
const BESIDE_AGAIN_MS = 60_000;
/** After this much without a check that agrees people are asked, between two turns. */
const SAGGED_MM = 30;
/** When one of the four points is somewhere else, somebody is in front of it. Not when that stays so. */
const COVERED_MS = 4000;
/** The log hears of it each time that it has moved so much more. */
const TELL_MM = 2;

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
  /** It can be another board than ours (see DetectionResult): the check of the 20 says nothing about that. */
  elsewhere?: boolean;
  /** Between two turns, with nothing in the board: the best moment to ask something. */
  between?: boolean;
}

export interface TwentyState {
  /** It isn't sure where the 20 is, so nothing counts. */
  doubts: boolean;
  /** The board is in the picture. */
  sees: boolean;
  /** It can be another board than ours, so people are asked that first. Only while it doubts. */
  whose: boolean;
  /** A person said that it is ours. It still checks the 20 there, so nobody has to do anything now. */
  answered: boolean;
  /** It is checking the 20, and doesn't doubt yet. Nothing counts meanwhile. */
  checks: boolean;
}

/** How long a check took, and what ran it. `loadMs`: when its model had to be loaded first. */
export interface TwentyTimes {
  ms: number;
  on: "webgpu" | "wasm";
  loadMs?: number;
}
/** Why a check couldn't be done. "slow": it wasn't there in time, and "none": this page has nothing to check with. */
export type NoCheck = CheckProblem | "slow" | "none";
/**
 * For the camera log: what a check found, why it couldn't be done, or what a person said: that this is the 20, that it is
 * another number, or that the phone has to ask again. `kept`: somebody said it before, and the check finds the same as then.
 * `beside`: it went on counting during the check. `mm`: how far the board has moved since it was last approved. `sagged`: it
 * moved so far that people are asked again.
 */
export type TwentyNote =
  | (TwentyCheck & Partial<TwentyTimes> & { counts: boolean; kept?: true; beside?: true; mm?: number })
  | { slant: number; mm: number; sagged?: true }
  | { slant: number; none: NoCheck }
  | { slant: number; said: "20" | "another" | "again" };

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
 * never overruled: what someone says is the 20 stays so, for as long as the page is open and the board stays there. After
 * that it only helps a check that isn't sure (see keptTwenty.ts).
 */
export class Twenty {
  private state: TwentyState = { doubts: false, sees: false, whose: false, answered: false, checks: false };
  private readonly listeners = new Set<() => void>();
  /** Where the board was when the camera was last sure. Null until then. It goes along with a phone that sags. */
  private sure: BoardPlace | null = null;
  /** Where it was really approved, by a check that agreed or by a person. */
  private approved: BoardPlace | null = null;
  private followedAt = 0;
  private toldMm = 0;
  private besideAt = -Infinity;
  /** Where the board was when the check began that runs beside the counting. Null once it moved, or anything else happened. */
  private beside: BoardPlace | null = null;
  /** People were asked since the last look that counted. */
  private asked = false;
  /** Since when one of the four points is somewhere else. */
  private coveredSince: number | null = null;
  /** The board was seen turned by more than half a number since then. */
  private spun = false;
  /** Where a person said that it is the 20, and when. */
  private said: BoardPlace | null = null;
  private saidTime = 0;
  /** What somebody said before, also before the page was opened. */
  private kept: KeptTwenty | null;
  /** When that was, for as long as the phone keeps it. Null when it keeps nothing. */
  private stored: number | null;
  /** What the last check found, and where. Not after one that couldn't be done, nor once the board was somewhere else. */
  private found: { check: TwentyCheck; place: BoardPlace } | null = null;
  /** Where a person read another number. No check changes that, and it goes before what was sure around there. */
  private denied: BoardPlace | null = null;
  /**
   * The checks agree, or one found the same as when somebody said it. But somebody is busy on the page: the question would
   * go from under a finger.
   */
  private agreed: false | "checks" | "kept" = false;
  /** Since when a check is wanted that can't be done. */
  private askedSince: number | null = null;
  private doubtSince = 0;
  /** Where a person said that it is our board. It can still take the wrong number for the 20. */
  private chosen: BoardPlace | null = null;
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
  private goes: GoesOn = "on";
  /** The board is in another place in the picture, and that wasn't told yet. */
  private wentElsewhere = false;

  /**
   * `happened`: something else after each thing that happens in the game, also when the score is the same again. Null while
   * this phone may not have heard of it.
   */
  constructor(
    private readonly note: (what: TwentyNote) => void = () => undefined,
    private readonly happened: () => string | null = () => null,
    /** Somebody is touching the page, or did just now. */
    private readonly busy: (at: number) => boolean = () => false,
    private readonly keeps: Keeps = KEEPS_NOTHING,
    /** The time of day. */
    private readonly now: () => number = Date.now,
  ) {
    this.kept = keeps.load();
    this.stored = this.kept?.at ?? null;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): TwentyState => this.state;

  /** When somebody said that this is the 20, for as long as it counts because of that. */
  readonly saidAt = (): number | null => (this.said && !this.state.doubts ? this.saidTime : null);

  /** Where the board is now, for what people see of it. */
  place(): BoardPlace | null {
    return this.last;
  }

  /**
   * The page can be open in another tab too, and somebody took their "20" back there, or said it again. What this one had
   * is over then, and it has to check for itself.
   */
  readonly hearOfTabs = (): void => {
    const kept = this.keeps.load();
    const isOver = this.stored !== null && kept?.at !== this.stored;
    this.kept = kept;
    this.stored = kept?.at ?? null;
    if (!isOver) return;
    if (this.sure && this.said && isIn(this.sure, this.said)) this.sure = null;
    this.said = null;
    this.agreed = false;
    this.tell();
  };

  /** The camera starts, and knows nothing yet but what a person said. */
  cameraStarts(): void {
    this.hearOfTabs();
    this.sure = this.said;
    this.coveredSince = this.beside = null;
    this.last = this.movingSince = this.rest = this.checkedPlace = this.waitingSince = this.chosen = null;
    this.askedSince = null;
    this.agreed = false;
    this.moved = 0;
    this.spun = false;
    this.rounds = [];
    this.seenAt = -Infinity;
    this.goes = "on";
    this.update({ doubts: false, sees: false, whose: false, checks: false });
  }

  /** Whether it has to be checked before anything counts. */
  isUnknown = (): boolean => this.sure === null;

  /** The camera took another board, so all that it knew was about the wrong one. */
  otherBoard(): void {
    this.said = this.denied = null;
    this.forget();
    this.cameraStarts();
    this.goes = "again";
  }

  /**
   * What to do with a look: "counts", "waits", or "check" to look again at the same picture (see `checked`). A look
   * without a board counts: it says nothing about numbers.
   */
  look(
    { boardFound, calibration, frame, elsewhere = false, between = false }: Look,
    at: number,
  ): "counts" | "waits" | "check" {
    const slant = boardFound ? slantOf(calibration) : null;
    if (slant !== null) this.seenAt = at;
    this.update({ sees: at - this.seenAt < LOST_MS });
    if (slant === null) return "counts";
    const now: BoardPlace = { points: calibration.map(({ x, y }) => ({ x, y })), frame, slant };
    const before = this.last;
    this.last = now;
    if (this.found && !isIn(now, this.found.place)) this.found = null;
    this.waitingSince ??= at;
    if (!before || !this.rest || shift(now, before) > STILL_MM || shift(now, this.rest.place) > MOVED_MM)
      this.rest = { place: now, since: at };
    const rests = at - this.rest.since >= REST_MS;

    if (elsewhere) {
      if (!this.chosen || !isIn(now, this.chosen)) {
        // Only a person can say so, however sure it was of this board before the game. Without an answer it goes on
        // once ours is back in its place.
        this.chosen = null;
        this.doubt();
        this.update({ whose: true });
        return "waits";
      }
      // From now on its old place says nothing any more.
      this.sure = null;
    }
    const sure = this.sureOf();
    if (sure) {
      // Not when the board turned meanwhile: a phone on its side can see it in the same place, with other numbers.
      if (!this.spun && isIn(now, sure)) {
        if (this.state.doubts && this.busy(at)) return "waits";
        if (this.state.doubts || this.movingSince !== null) this.becomeSure(sure);
        this.moved = 0;
        this.coveredSince = null;
        if (this.follow(now, at) > SAGGED_MM && between) {
          this.note({ slant, mm: this.sagged(), sagged: true });
          this.stops();
          return "waits";
        }
        return this.counts(at);
      }
      // A phone that moves takes all four points along.
      this.coveredSince = inPlace(now, sure) === 3 ? (this.coveredSince ?? at) : null;
      if (this.coveredSince !== null && at - this.coveredSince < COVERED_MS) return "waits";
      if (++this.moved >= MOVED_LOOKS) this.beside = null;
      if (this.moved >= MOVED_LOOKS || this.state.doubts)
        this.spun ||= Math.abs(turn(slant - sure.slant)) > HALF_NUMBER;
    }
    if (!this.chosen) this.update({ whose: false });
    if (this.agreed) {
      if (this.checkedPlace && isIn(now, this.checkedPlace)) {
        if (this.busy(at)) return "waits";
        this.approves(now, this.agreed === "kept");
        return this.counts(at);
      }
      this.agreed = false;
    }
    if (!this.wantsCheck(now, rests, at)) return "waits";
    if (this.isDenied(now)) {
      // Only another place in the picture can change what they saw.
      this.asks();
      return "waits";
    }
    if (!this.state.doubts) this.update({ checks: true });
    return "check";
  }

  private wantsCheck(now: BoardPlace, rests: boolean, at: number): boolean {
    if (this.state.doubts) {
      const another = !this.checkedPlace || !isIn(now, this.checkedPlace);
      const soon = rests && (another || this.rounds.at(-1) === true);
      const isLong = at - this.doubtSince > LONG_DOUBT_MS;
      return soon || at - this.checkedAt >= (isLong ? AGAIN_LATER_MS : AGAIN_MS);
    }
    // At the start: nobody waits for a phone that stands still already.
    if (!this.sureOf()) return true;
    if (this.moved < MOVED_LOOKS) return false;
    if (this.movingSince === null) this.rounds = [];
    this.movingSince ??= at;
    return rests || at - this.movingSince >= RESTLESS_MS;
  }

  /**
   * The check that was asked for can't be done: not yet, or not at all because of `why`. Nothing is approved without it, so
   * then people have to say it. The look doesn't count.
   */
  unchecked(at: number, why: NoCheck | null): false {
    this.askedSince ??= at;
    this.found = null;
    const isAsking = this.state.doubts && !this.chosen;
    if (isAsking || (why === null && at - this.askedSince < WAIT_MS)) return false;
    this.note({ slant: this.last!.slant, none: why ?? "slow" });
    this.asks();
    return false;
  }

  private asks(): void {
    this.doubt();
    this.chosen = this.askedSince = null;
    this.update({ whose: false });
  }

  /** What the check said. Returns whether the look counts now. */
  checked(check: TwentyCheck & Partial<TwentyTimes>, at: number): boolean {
    this.checkedAt = at;
    this.checkedPlace = this.last;
    // The board is somewhere else now, so what someone said is over. Unless they said it while this ran.
    if (this.said && (this.spun || !isIn(this.last!, this.said))) this.said = null;
    // Somebody read the number while it ran.
    if (this.isDenied(this.last!)) {
      this.note({ ...check, counts: false });
      return false;
    }
    this.found = { check, place: this.last! };
    this.rounds.push(check.agrees);
    const { rounds } = this;
    // One odd look stops nobody: then it takes two of three. After a doubt it takes two in a row.
    const agrees = this.state.doubts
      ? rounds.length >= 2 && rounds.slice(-2).every(Boolean)
      : rounds[0] === true || rounds.filter(Boolean).length >= 2;
    const asThen = this.kept !== null && isAsThen(this.kept, check, this.last!, this.now());
    const isRight = agrees || asThen;
    this.agreed = isRight && this.state.doubts && this.busy(at) && (asThen ? "kept" : "checks");
    const right = isRight && !this.agreed;
    if (right) this.approves(this.last!, asThen);
    else if (!isRight && rounds.filter((agrees) => !agrees).length >= 2) {
      // It finds something else than then, so what somebody said isn't about this.
      this.forget();
      this.asks();
    }
    this.note({ ...check, counts: right, ...(asThen && { kept: true as const }) });
    if (right) this.counts(at);
    return right;
  }

  /** How far the board has moved since it was last approved, in mm. */
  private sagged(): number {
    return this.sure && this.approved ? shift(this.sure, this.approved) : 0;
  }

  /** The place where it counts goes along with the board, but only slowly. Returns how far that is by now. */
  private follow(now: BoardPlace, at: number): number {
    const sure = this.sure!;
    const mm = shift(now, sure);
    const step = (FOLLOW_MM * Math.min(at - this.followedAt, FOLLOW_MS)) / 60_000;
    this.followedAt = at;
    if (mm > 0) {
      const part = Math.min(1, step / mm);
      const points = sure.points.map((p, i) => ({
        x: p.x + part * (now.points[i]!.x - p.x),
        y: p.y + part * (now.points[i]!.y - p.y),
      }));
      this.sure = { points, frame: now.frame, slant: slantOf(points) ?? sure.slant };
      if (this.said) this.said = this.sure;
    }
    const all = this.sagged();
    if (Math.abs(all - this.toldMm) >= TELL_MM) {
      this.toldMm = all;
      this.note({ slant: this.sure!.slant, mm: all });
      // What somebody said before is about this place too, also after a reload.
      if (this.kept) {
        this.kept = { ...this.kept, points: this.sure!.points };
        this.keeps.save(this.kept);
      }
    }
    return all;
  }

  /** Whether it wants a check beside the counting, of the look that just counted. */
  wantsBeside(at: number): boolean {
    return !this.state.doubts && this.sagged() >= BESIDE_MM && at - this.besideAt >= BESIDE_AGAIN_MS;
  }

  /** That check begins, with the look that just counted. */
  besideBegins(at: number): void {
    this.besideAt = at;
    this.beside = this.last;
  }

  /** What a check found that ran beside the counting. */
  checkedBeside(check: TwentyCheck & Partial<TwentyTimes>): void {
    const mm = this.sagged();
    const place = this.beside;
    this.beside = null;
    if (!place) {
      // The phone moved meanwhile, or somebody said something. So this says nothing any more, and it begins anew.
      this.besideAt = -Infinity;
      return;
    }
    const asThen = this.kept !== null && isAsThen(this.kept, check, place, this.now());
    const isRight = check.agrees || asThen;
    // Not when there was no board in that look: somebody was in front of it.
    const isAnother = check.why === "another" && check.turned.at(-1) !== null;
    this.note({ ...check, counts: !isAnother, beside: true, mm, ...(asThen && { kept: true as const }) });
    if (isRight) {
      this.approved = place;
      this.toldMm = this.sagged();
      this.besideAt = -Infinity;
    } else if (isAnother) this.stops();
  }

  /** What was approved doesn't hold any more, so people are asked. */
  private stops(): void {
    this.sure = this.approved = this.said = null;
    this.forget();
    this.asks();
  }

  /** A check agreed, or a person said it. */
  private approves(place: BoardPlace, asThen = false): void {
    this.approved = place;
    this.toldMm = 0;
    this.besideAt = -Infinity;
    this.beside = null;
    this.becomeSure(place, asThen);
  }

  /** Someone says that this is the 20, about what they saw: the board can have moved since. */
  answer(place: BoardPlace | null = this.last): void {
    if (!place) return;
    this.note({ slant: place.slant, said: "20" });
    if (this.isDenied(place)) this.denied = null;
    const { found } = this;
    // Before the page hears of it.
    [this.said, this.saidTime] = [place, this.now()];
    this.approves(place);
    this.kept = found && isIn(place, found.place) ? keepable(found.check, found.place, this.saidTime) : null;
    if (this.kept) this.keeps.save(this.kept);
    else this.keeps.forget();
    this.stored = this.keeps.load()?.at ?? null;
  }

  /** Someone reads another number there. The question stays until the board is somewhere else in the picture. */
  isAnother(place: BoardPlace | null = this.last): void {
    if (!place) return;
    this.note({ slant: place.slant, said: "another" });
    this.deny(place);
  }

  /**
   * All scores are wrong, so what somebody said is as well. No check takes this question away: that could agree with the
   * same wrong number.
   */
  readonly askAgain = (): void => {
    const place = this.sure ?? this.last;
    if (!place) return;
    this.note({ slant: place.slant, said: "again" });
    this.deny(place);
    this.asks();
  };

  private deny(place: BoardPlace): void {
    this.denied = place;
    this.beside = null;
    if (this.said && this.isDenied(this.said)) this.said = null;
    this.agreed = false;
    this.rounds = [];
    this.forget();
  }

  private forget(): void {
    this.kept = this.stored = null;
    this.keeps.forget();
  }

  private isDenied(place: BoardPlace): boolean {
    return this.denied !== null && shift(place, this.denied) <= DENIED_MM;
  }

  /**
   * Where it counts without a check. It is about the place that was approved and not the look of now: a board that
   * trembles at the edge of what somebody denied would give the question again and again.
   */
  private sureOf(): BoardPlace | null {
    return this.sure && !this.isDenied(this.sure) ? this.sure : null;
  }

  /** Someone wants the check once more, while the page asks. */
  checkAgain(): void {
    if (!this.state.doubts || this.state.whose) return;
    this.checkedPlace = this.askedSince = this.movingSince = null;
    this.agreed = false;
    this.moved = MOVED_LOOKS;
    this.rounds = [];
    // Nobody knows what happened meanwhile.
    this.goes = "again";
    this.update({ doubts: false, checks: true });
  }

  /** Someone says that this is our board. The phone can have been turned too, so then it checks the 20 there. */
  isOurs(place: BoardPlace): void {
    this.chosen = place;
    this.said = this.checkedPlace = null;
    this.forget();
    this.checkedAt = -Infinity;
    this.spun = false;
    this.rounds = [];
    this.update({});
  }

  /** Whether it is sure of the board that it saw last, in the place where it saw it. */
  isSure = (): boolean => {
    const sure = this.sureOf();
    return !this.state.doubts && sure !== null && this.last !== null && isIn(this.last, sure);
  };

  /** How the counting goes on with a look that counts. Asked once for each. */
  goesOn(): GoesOn {
    const { goes } = this;
    this.goes = "on";
    return goes;
  }

  /** Whether people were asked since the last look that counted. Asked once for each. */
  wasAsked(): boolean {
    const { asked } = this;
    this.asked = false;
    return asked;
  }

  /** Whether the board is in another place in the picture since the last look that counted. Asked once for each. */
  hasMoved(): boolean {
    const { wentElsewhere } = this;
    this.wentElsewhere = false;
    return wentElsewhere;
  }

  private counts(at: number): "counts" {
    if (this.waitingSince !== null && at - this.waitingSince > LONG_MS && this.goes === "on") this.goes = "gap";
    this.waitingSince = null;
    return "counts";
  }

  /** `asThen`: because of what somebody said before. */
  private becomeSure(place: BoardPlace, asThen = false): void {
    if (this.state.doubts) {
      // In its old place, and nothing happened: then the darts that the camera had are still those of this turn.
      const nothing = this.before !== null && this.before === this.happened();
      this.goes = nothing && this.sure !== null && isIn(place, this.sure) ? "gap" : "again";
    }
    if (this.sure && !isIn(place, this.sure)) this.wentElsewhere = true;
    this.sure = place;
    if (asThen) [this.said, this.saidTime] = [place, this.kept!.at];
    // The phone or the board was moved.
    else if (this.kept && !isWhere(place, this.kept)) this.forget();
    this.chosen = null;
    this.spun = false;
    this.moved = 0;
    this.movingSince = this.askedSince = null;
    this.agreed = false;
    this.rounds = [];
    this.update({ doubts: false, whose: false, checks: false });
  }

  private doubt(): void {
    if (this.state.doubts) return;
    this.asked = true;
    this.before = this.happened();
    this.movingSince = this.beside = null;
    this.moved = 0;
    this.rounds = [];
    this.doubtSince = this.seenAt;
    this.update({ doubts: true, checks: false });
  }

  private update(next: Partial<Omit<TwentyState, "answered">>): void {
    const state = { ...this.state, ...next, answered: this.chosen !== null };
    if ((["doubts", "sees", "whose", "answered", "checks"] as const).every((key) => state[key] === this.state[key]))
      return;
    this.state = state;
    this.tell();
  }

  private tell(): void {
    for (const listener of this.listeners) listener();
  }
}

const turn = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180;
const shift = (now: BoardPlace, from: BoardPlace) =>
  now.frame.width === from.frame.width && now.frame.height === from.frame.height
    ? boardShift(now.points, from.points)
    : Infinity;
/** How many of the four points are where they were. */
const inPlace = (now: BoardPlace, from: BoardPlace) =>
  now.frame.width === from.frame.width && now.frame.height === from.frame.height
    ? pointShifts(now.points, from.points).filter((mm) => mm <= MOVED_MM).length
    : 0;
/** The board is in the same place: then the same part of it is at the top. */
export const isIn = (now: BoardPlace, place: BoardPlace) => shift(now, place) <= MOVED_MM;
