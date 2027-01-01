import type { Crop, DetectionResult } from "@knurl/detector-onnx";
import { boardSquare } from "../training/square";
import { ringIn } from "./photo";
import type { Grey } from "./change";
import { Stillness, TurnWatch, type Look, type Tip } from "./turnWatch";

/** A picture that is drawn and not kept yet. */
export interface Shot {
  /** How sharp it is, next to another one of the same that is as large. */
  sharp: number;
  /** In pixels. */
  side: number;
}
export interface Hands {
  /**
   * The newest picture of the camera, small and grey. `square`: all of it as a part of the picture's width, so that it stays
   * the same when the camera gives another size.
   */
  grey: (square: Crop) => Grey | null;
  /** Draws the camera's picture as it is now, as large as it is. `seen`: what the model saw in it just before. */
  shoot: (square: Crop, seen: DetectionResult) => Shot;
  /** Of the empty board, just before the first dart of this turn. */
  empty: (turn: number, shot: Shot) => void;
  /** `instead`: of the last one of this turn. */
  kept: (turn: number, shot: Shot, instead: boolean) => void;
  sound: (of: "picture" | "turn" | "lost") => void;
  /** The darts of this turn are out, or somebody said so. */
  over: (turn: number) => void;
}

/**
 * - "waits": for an empty board that is still. `darts`: there seem to be darts in it. `doubts`: nobody can say whether there
 *   are: a person has to take them out, or say that there are none. `broke`: something came in between. "kept": so the turn
 *   before this one ended with the pictures that it had. "again": there were none, so this turn begins again. "next": neither,
 *   such as when somebody stopped and throws on later.
 *   `said`: somebody said that the board is empty, and now it only has to be still.
 * - "throws": `ready`: there is a picture of all that is in it, so the next dart can come.
 * - "lost": the board isn't in view.
 * - "stopped": the camera gives nothing any more, such as after a call.
 */
export type Broke = "kept" | "again" | "next" | null;
export type TurnsState =
  | { is: "waits"; darts: boolean; doubts: boolean; broke: Broke; said: boolean }
  | { is: "throws"; ready: boolean }
  | { is: "lost" }
  | { is: "stopped" };

/** The square is another one when it moved or grew by this part of it, in so many looks. */
const MOVED = { part: 0.04, looks: 3 };
const LOST_MS = 6000;
/** So long without a look, and the camera has stopped. A slow phone takes a few seconds for one. */
export const STOPPED_MS = 10_000;
/** So many looks without a dart before the board is empty. */
const EMPTY_LOOKS = 3;
/** So long the model says that there are darts, before the page does. */
const DARTS_MS = 2000;
/** Another try has to be clearly sharper: otherwise the first one has less chance of something that came after it. */
const SHARPER = 1.05;

const tipsOf = (r: DetectionResult): Tip[] =>
  [...r.darts, ...r.others].map(({ boardX, boardY }) => ({ boardX, boardY }));

/**
 * The turns after each other, without anybody at the phone. Nobody says afterwards which darts belong together, so a turn
 * only has what was thrown in one go. When something comes in between, it ends with the pictures that it has.
 */
export class Turns {
  state: TurnsState;
  private readonly listeners = new Set<() => void>();
  private square: Crop | null = null;
  /** The shortest side of the double ring in the camera's pixels, in the last look that found the board. */
  ring: number | null = null;
  private moved = 0;
  private still = new Stillness();
  private watch: TurnWatch | null = null;
  /** Of the last picture, as long as there can be a sharper one. */
  private best: Shot | null = null;
  /** The newest without anything new in it. It counts once the darts come out. */
  private aside: { shot: Shot; at: number } | null = null;
  private lastAt = -Infinity;
  /** When the board was empty before this turn. */
  private beganAt = -Infinity;
  private emptyLooks: DetectionResult[] = [];
  private dartsSince: number | null = null;
  private seenAt: number | null = null;
  private saidEmpty = false;
  private lookedAt: number | null = null;

  constructor(
    private readonly hands: Hands,
    public turn: number,
    /**
     * The darts of the turn before can still be in the board, and the model can miss one. Then somebody has to have been
     * there after this moment, or say that it's empty.
     */
    private doubtsSince: number | null = null,
    public broke: Broke = null,
  ) {
    this.state = this.waiting();
  }
  private waiting(darts = false): TurnsState {
    return { is: "waits", darts, doubts: this.doubts, broke: this.broke, said: this.saidEmpty };
  }
  private get doubts(): boolean {
    return this.doubtsSince !== null && this.still.largeAt <= this.doubtsSince && !this.saidEmpty;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly get = (): TurnsState => this.state;
  private say(next: TurnsState): void {
    if (JSON.stringify(next) === JSON.stringify(this.state)) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  /** Several times a second. */
  tick(at: number): void {
    this.lookedAt ??= at;
    if (at - this.lookedAt >= STOPPED_MS && this.state.is !== "stopped") {
      this.hands.sound("lost");
      this.interrupted(at);
      this.say({ is: "stopped" });
    }
    if (this.state.is === "stopped" || !this.square) return;
    const grey = this.hands.grey(this.square);
    if (!grey) return;
    if (this.watch) this.watch.picture(grey, at);
    else this.still.add(grey, at);
    if (this.watch && this.state.is === "throws") this.say({ is: "throws", ready: !this.watch.isBusy });
  }

  /** Nobody knows what happened meanwhile: the page was away, or the camera was. */
  interrupted(at: number): void {
    this.lookedAt = at;
    this.seenAt = null;
    this.breaks(at, at);
  }

  /** The turn that was going on can't go on. What it has is still of one go, and without anything it begins again. */
  private breaks(at: number, since: number): void {
    this.still.forget();
    this.emptyLooks = [];
    if (this.hasPictures) return this.end("kept", since);
    // Somebody can have thrown one that there is no picture of.
    if (this.watch) [this.doubtsSince, this.broke] = [at, "again"];
    this.watch = null;
    this.say(this.waiting());
  }

  /** What the model found in its picture of `at`. */
  look(r: DetectionResult, at: number): void {
    this.lookedAt = at;
    this.seenAt ??= at;
    if (this.state.is === "stopped") this.say(this.waiting());
    if (!r.boardFound) {
      this.emptyLooks = [];
      if (at - this.seenAt >= LOST_MS && this.state.is !== "lost") {
        this.hands.sound("lost");
        this.say({ is: "lost" });
      }
      this.watch?.look({ at, boardFound: false, darts: [], others: [] });
      return;
    }
    this.seenAt = at;
    if (this.state.is === "lost") {
      // It fell, or somebody stood there for long.
      this.square = null;
      this.bumped(at);
    }
    if (this.isElsewhere(r, at)) return;
    // What is drawn now has to be what the model saw: only when nothing moved since.
    const grey = this.hands.grey(this.square!);
    if (!grey || !(this.watch?.still ?? this.still).isAs(grey)) return;
    if (this.watch) this.follow(this.watch, r, at);
    else this.begin(r, at);
  }

  /** Whether the phone was moved. While something moves nobody knows: an arm can hide a part of the board. */
  private isElsewhere(r: DetectionResult, at: number): boolean {
    const inPixels = boardSquare(r.calibration, r.frame);
    if (!inPixels) return true;
    const { width } = r.frame;
    this.ring = ringIn(r.calibration, r.frame)?.short ?? null;
    const next = { x: inPixels.x / width, y: inPixels.y / width, size: inPixels.size / width };
    if (!this.square) {
      this.square = next;
      return true;
    }
    const { x, y, size } = this.square;
    const middle = (c: Crop) => ({ x: c.x + c.size / 2, y: c.y + c.size / 2 });
    const [a, b] = [middle(next), middle({ x, y, size })];
    const far = MOVED.part * size;
    const isOther = Math.hypot(a.x - b.x, a.y - b.y) > far || Math.abs(next.size - size) > far;
    this.moved = isOther && this.still.isStill ? this.moved + 1 : 0;
    // Until that's certain there is no picture either.
    if (this.moved < MOVED.looks) return this.moved > 0;
    this.square = next;
    this.bumped(at);
    return true;
  }

  /** From there the empty board looks otherwise. */
  private bumped(at: number): void {
    this.moved = 0;
    this.breaks(at, this.lastAt);
  }

  /** Waits until the board is empty and still. */
  private begin(r: DetectionResult, at: number): void {
    const grey = this.still.now();
    if (!grey || at < this.still.since!) return;
    if (this.saidEmpty) {
      this.emptyLooks = [r];
      return this.start(grey, r, at);
    }
    if (r.darts.length > 0) {
      this.emptyLooks = [];
      this.dartsSince ??= at;
      if (at - this.dartsSince >= DARTS_MS) this.say(this.waiting(true));
      return;
    }
    this.dartsSince = null;
    if (this.state.is === "waits") this.say(this.waiting());
    if (this.doubts) {
      this.emptyLooks = [];
      return;
    }
    this.emptyLooks.push(r);
    if (this.emptyLooks.length >= EMPTY_LOOKS) this.start(grey, r, at);
  }

  private start(grey: Grey, r: DetectionResult, at: number): void {
    this.hands.empty(this.turn, this.hands.shoot(this.square!, r));
    this.watch = new TurnWatch({ grey, tips: this.emptyLooks.flatMap(tipsOf) }, this.still, at);
    this.beganAt = at;
    this.emptyLooks = [];
    this.dartsSince = null;
    this.saidEmpty = false;
    this.doubtsSince = null;
    if (this.broke) this.hands.sound("turn");
    this.broke = null;
    this.say({ is: "throws", ready: true });
  }

  /** Somebody says that the board is empty, whatever the model sees in it. With its next look. */
  isEmpty(): void {
    if (this.watch) return;
    this.saidEmpty = true;
    if (this.state.is === "waits") this.say(this.waiting());
  }

  /** Whether there can be darts in the board when somebody goes away from it now: no picture of the next turn may be of those. */
  get isUnsure(): boolean {
    return this.watch !== null || this.doubts || this.state.is !== "waits" || this.state.darts;
  }

  private follow(watch: TurnWatch, r: DetectionResult, at: number): void {
    const look: Look = {
      at,
      boardFound: true,
      darts: tipsOf({ ...r, others: [] }),
      others: tipsOf({ ...r, darts: [] }),
    };
    const says = watch.look(look);
    if (!says) return;
    if (says.is === "over") {
      this.hands.sound("turn");
      return this.end();
    }
    // The new dart is still in it: that has to come out first, and no picture of it is in this turn.
    if (says.is === "mixed") return this.end("kept", at);
    if (says.is === "moved") return this.bumped(at);
    if (says.is === "keep") {
      this.aside = { shot: this.hands.shoot(this.square!, r), at };
      return;
    }
    const shot = this.hands.shoot(this.square!, r);
    if (!("again" in says && says.again)) {
      this.best = shot;
      this.lastAt = at;
      this.hands.kept(this.turn, shot, false);
      this.hands.sound("picture");
    } else if (this.best && shot.side >= this.best.side && shot.sharp > SHARPER * this.best.sharp) {
      // Made smaller everything looks sharper, and the camera can fall back to a smaller picture at any moment.
      this.best = shot;
      this.hands.kept(this.turn, shot, true);
    }
  }

  /**
   * Somebody presses Next turn, or stops. Then somebody was at the board after the last picture, or has to go there. Without a
   * picture too: there can be a dart that nothing saw. One that hasn't begun isn't skipped.
   */
  next(): void {
    if (!this.watch) return;
    if (this.hasPictures) this.end("kept", this.lastAt);
    else this.end(null, this.beganAt);
  }

  /** `doubtsSince`: the board isn't empty for sure, see the constructor. */
  private end(broke: Broke = null, doubtsSince: number | null = null): void {
    // A dart that nothing saw is only in the last picture from before somebody came.
    // When the camera fell back to a smaller picture since, it comes beside the larger one.
    if (this.aside && this.aside.at > this.lastAt)
      this.hands.kept(this.turn, this.aside.shot, this.aside.shot.side >= (this.best?.side ?? 0));
    this.aside = this.best = this.watch = null;
    this.lastAt = -Infinity;
    this.doubtsSince = doubtsSince;
    this.broke = broke;
    this.saidEmpty = false;
    this.dartsSince = null;
    const { turn } = this;
    this.turn++;
    this.emptyLooks = [];
    this.say(this.waiting());
    this.hands.over(turn);
  }

  get hasPictures(): boolean {
    return (this.watch?.pictures ?? 0) > 0;
  }
}
