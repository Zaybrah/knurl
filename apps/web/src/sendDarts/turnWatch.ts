import { changes, meanOf, movement, sizeOf, type Grey } from "./change";

/** A point that the model takes for a dart, in mm from the bull. */
export interface Tip {
  boardX: number;
  boardY: number;
}
/** One look of the model. */
export interface Look {
  /** When its picture was made. */
  at: number;
  boardFound: boolean;
  darts: readonly Tip[];
  /** Too weak to count as a dart, but never nothing. */
  others: readonly Tip[];
}

/** The board without darts, as the pixels and the model see it. */
export interface Empty {
  grey: Grey;
  /** Something on this board that the model takes for a dart. */
  tips: readonly Tip[];
}

/**
 * - "take": the picture of this look has something new in it. `again`: of the same darts, for when it's sharper.
 * - "keep": nothing new, as far as anybody can tell. Once the darts come out, the last one that was kept is the last
 *   picture of the turn: a dart that neither the pixels nor the model saw is in it too.
 * - "over": the darts are out.
 * - "mixed": somebody took darts out, and now there is a new one. So that is of the next turn, and this one ends before it.
 * - "moved": the phone or the board isn't where it was. Nobody knows any more how the empty board looks from there.
 */
export type Says = { is: "take"; again: boolean } | { is: "keep" } | { is: "over" | "mixed" | "moved" } | null;

/** So many pictures after each other, over at least so long, have to be the same before the board is still. */
const STILL = { pictures: 4, ms: 450 };
/** Up to this part of the board is noise, or a flight that trembles. */
const TREMBLES = 0.004;
/**
 * Somebody is in front of the board when more than this part moves in so many of the last pictures. A dart can change as
 * much, but it does that once.
 */
const SOMEBODY = { part: 0.015, pictures: 3, ofMs: 1000 };
/** It takes work, so not each picture is compared. */
const COMPARES_MS = 200;
/** After a picture so many more of the same, as long as nothing moves: the sharpest one stays. */
const TRIES = 3;
/** So long nobody may have moved in front of the board before a picture of it. */
const ALONE_MS = 1000;
/** So often a picture is kept while nothing changes. */
const KEEPS_MS = 2000;
/** With somebody there, only a change up to this many dots can be a dart. A hand that rests on the board is more. */
const DART_AT_MOST = 2000;
/** Without, more than this is light, or somebody that it didn't see coming. Once it stays so long it gets a picture too. */
const WIDE = { dots: 6000, ms: 4000 };
/** A change has to stay so long: as long as the mean of the last pictures reaches back, or it's half of a dart. */
const STAYS_MS = 480;
/** So much of a change looks like the empty board again: then something went, and nothing came. */
const IS_GONE = 0.3;
/** Two points further apart than this aren't the same dart. */
const SAME_MM = 12;
/** The board has to be empty and still for so long, in so many looks of the model. */
const OVER = { ms: 2000, looks: 3 };

const isNear = (tip: Tip, all: readonly Tip[]): boolean =>
  all.some((t) => Math.hypot(t.boardX - tip.boardX, t.boardY - tip.boardY) <= SAME_MM);

/** Follows the last few pictures: what stands still, and what moved. */
export class Stillness {
  private last: { grey: Grey; at: number }[] = [];
  private before: Grey | null = null;
  private movedAt: number[] = [];
  /** Since when nothing moves, or null. */
  since: number | null = null;
  /** When somebody last moved there. */
  largeAt = -Infinity;

  add(grey: Grey, at: number): void {
    const moves = this.before ? movement(grey, this.before) : 0;
    this.before = grey;
    if (moves >= SOMEBODY.part) {
      this.movedAt = [...this.movedAt.filter((t) => at - t <= SOMEBODY.ofMs), at];
      if (this.movedAt.length >= SOMEBODY.pictures) this.largeAt = at;
    }
    if (moves > TREMBLES) this.last = [];
    // Also against the oldest: what moves slowly is a little in each.
    else if (this.last[0] && movement(grey, this.last[0].grey) > TREMBLES) this.last = [];
    if (this.last.length === 0) this.since = at;
    this.last = [...this.last, { grey, at }].slice(-STILL.pictures);
  }

  forget(): void {
    this.last = [];
    this.movedAt = [];
    this.before = null;
    this.since = null;
  }

  /** Nothing moved, also not in this newer picture. */
  isAs(grey: Grey): boolean {
    const last = this.last.at(-1);
    return last !== undefined && movement(grey, last.grey) <= TREMBLES;
  }

  get isStill(): boolean {
    const last = this.last.at(-1);
    return last !== undefined && this.last.length >= STILL.pictures && last.at - this.since! >= STILL.ms;
  }

  /** What it looks like now, without the camera's noise. Null while something moves. */
  now(): Grey | null {
    return this.isStill ? meanOf(this.last.map((p) => p.grey)) : null;
  }
}

/**
 * One turn, from an empty board until the darts are out. It goes by what changes in the picture as well as by the model:
 * a dart that the model misses is worth most. It never counts darts, because a lamp can change the picture too.
 *
 * In doubt it takes one picture too many, and in doubt a turn isn't over: whoever throws has a button for that.
 */
export class TurnWatch {
  /** In the last picture that was taken, or of the empty board. */
  private seen: Grey;
  /** What the model took for darts in this turn. */
  private tipsSeen: readonly Tip[];
  /** What it took for one and then no more, without anything that changed: something printed, or a shadow. */
  private flickers: Tip[] = [];
  /** In its last look, and nowhere before. */
  private newTips: readonly Tip[] = [];
  private keptAt = -Infinity;
  private isSame = false;
  private comparedAt = -Infinity;
  /** Next to the empty board: of this still picture. */
  private fromEmpty: { of: Grey; change: ReturnType<typeof changes> } | null = null;
  private isMoved = false;
  /** Since when the still picture differs from the last one that was taken. */
  private changedAt: number | null = null;
  private wideSince: number | null = null;
  /** Since when the model sees a dart that wasn't in the last picture. */
  private modelSawAt: number | null = null;
  private taken = 0;
  /** So many more tries at the last picture. */
  private tries = 0;
  /** Darts went away. What comes next is a hand, unless nobody is there any more. */
  private comesOut = false;
  /** Somebody was there then. So a dart that comes now is of the next turn. */
  private tookOut = false;
  /** When it last looked and nothing moved. */
  private stillAt = -Infinity;
  /** The pixels saw the darts of the last picture too. Otherwise they can't tell that those are out. */
  private canTell = false;
  /** Since when it's empty for both, and how many looks of the model said so. */
  private emptySince: number | null = null;
  private emptyLooks = 0;
  private startedAt: number;
  private now: Grey | null = null;

  constructor(
    private readonly empty: Empty,
    readonly still: Stillness,
    at: number,
  ) {
    this.seen = empty.grey;
    this.tipsSeen = empty.tips;
    this.startedAt = at;
  }

  /** How many pictures it asked for. */
  get pictures(): number {
    return this.taken;
  }

  /** Something changed, and there is no picture of it yet: throwing on can wait a moment. */
  get isBusy(): boolean {
    return !this.still.isStill || this.changedAt !== null;
  }

  private restart(): void {
    this.emptySince = null;
    this.emptyLooks = 0;
  }

  /** The newest picture, several times a second. */
  picture(grey: Grey, at: number): void {
    this.still.add(grey, at);
    if (!this.still.isStill) {
      this.now = null;
      this.isSame = false;
      this.changedAt = this.modelSawAt = null;
      this.tries = 0;
      return this.restart();
    }
    if (at - this.comparedAt < COMPARES_MS) return;
    this.comparedAt = at;
    this.now = this.still.now()!;
    const change = this.compare(this.now, at);
    this.isMoved = change === "moved";
    this.changedAt = change === "new" ? (this.changedAt ?? at) : null;
    if (change === "gone") {
      this.comesOut = true;
      this.tookOut ||= this.still.largeAt > this.stillAt;
      this.seen = this.now;
      this.canTell = true;
    }
    if (change !== "hand") this.stillAt = at;
    this.isSame = change === "same";
  }

  private toEmpty(): ReturnType<typeof changes> {
    const [now, { empty }] = [this.now!, this];
    if (this.fromEmpty?.of !== now) this.fromEmpty = { of: now, change: changes(now, empty.grey) };
    return this.fromEmpty.change;
  }

  /** What the still picture is, next to the last one that was taken. */
  private compare(now: Grey, at: number): "same" | "new" | "gone" | "hand" | "moved" {
    const change = changes(now, this.seen);
    if (!change) return "moved";
    const { patches } = change;
    const dots = sizeOf(patches);
    if (dots <= WIDE.dots) this.wideSince = null;
    if (patches.length === 0) return "same";
    const wasThere = this.still.largeAt > this.stillAt;
    const fromEmpty = this.toEmpty();
    const came = patches.filter((p) => !fromEmpty || p.filter((i) => fromEmpty.isOther[i]).length > IS_GONE * p.length);
    const went = this.taken > 0 && came.length < patches.length;
    if (went && (wasThere || this.comesOut || came.length === 0)) return came.length === 0 ? "gone" : this.hand(came);
    if (came.length === 0) return "same";
    if (wasThere && (this.comesOut || dots > DART_AT_MOST)) return this.stays(at) ? "new" : "hand";
    if (dots > WIDE.dots && !this.stays(at)) return "hand";
    return "new";
  }

  /** Some darts went, and there is something else: a hand that still holds on. */
  private hand(came: readonly number[][]): "new" | "hand" {
    const isThere = this.still.largeAt > this.stillAt;
    return isThere || sizeOf([...came]) > DART_AT_MOST ? "hand" : "new";
  }

  /** Something wide that stays is light. Not while darts come out: that's somebody who takes his time. */
  private stays(at: number): boolean {
    this.wideSince ??= at;
    return !this.comesOut && at - this.wideSince >= WIDE.ms;
  }

  /** A look of the model. Its picture is the one that is taken, with what the model saw in it. */
  look(l: Look): Says {
    const since = this.still.since;
    if (!this.now || since === null || l.at < since || !l.boardFound) {
      if (!l.boardFound) this.restart();
      return null;
    }
    if (this.isMoved) return { is: "moved" };
    const isAlone = l.at - this.still.largeAt >= ALONE_MS;
    if (this.tries > 0 && this.isSame && isAlone) {
      this.tries--;
      return { is: "take", again: true };
    }
    if (this.isSame) this.flickers.push(...this.newTips.filter((t) => !isNear(t, l.darts)));
    this.newTips = l.darts.filter((t) => !isNear(t, this.tipsSeen) && !isNear(t, this.flickers));
    this.modelSawAt = this.newTips.length > 0 && !this.comesOut ? (this.modelSawAt ?? l.at) : null;
    const stays = (from: number | null) => from !== null && l.at - from >= STAYS_MS;
    if (isAlone && (stays(this.changedAt) || stays(this.modelSawAt)))
      return this.tookOut ? { is: "mixed" } : this.take(l);
    if (this.isOver(l)) return { is: "over" };
    if (!this.isSame || !isAlone || this.comesOut || this.changedAt !== null || this.taken === 0) return null;
    if (l.at - this.keptAt < KEEPS_MS) return null;
    this.keptAt = l.at;
    return { is: "keep" };
  }

  private take(l: Look): Says {
    this.seen = this.now!;
    this.tipsSeen = [...this.tipsSeen, ...l.darts];
    this.newTips = [];
    this.canTell = (this.toEmpty()?.patches.length ?? 0) > 0;
    this.keptAt = l.at;
    this.taken++;
    this.changedAt = this.modelSawAt = null;
    this.comesOut = false;
    this.tries = TRIES;
    this.wideSince = null;
    this.startedAt = l.at;
    this.restart();
    return { is: "take", again: false };
  }

  /**
   * Only after a picture and after somebody was at the board, when it looks as it did without darts, and the model sees
   * nothing either, not even weakly where a dart was.
   */
  private isOver(l: Look): boolean {
    const { empty } = this;
    const isNone = (t: Tip) => isNear(t, empty.tips) || isNear(t, this.flickers);
    const isEmpty =
      this.taken > 0 &&
      this.canTell &&
      this.still.largeAt > this.startedAt &&
      this.toEmpty()?.patches.length === 0 &&
      l.darts.every(isNone) &&
      l.others.every((t) => isNone(t) || !isNear(t, this.tipsSeen));
    if (!isEmpty) {
      this.restart();
      return false;
    }
    this.emptySince ??= l.at;
    this.emptyLooks++;
    return this.emptyLooks >= OVER.looks && l.at - this.emptySince >= OVER.ms;
  }
}
