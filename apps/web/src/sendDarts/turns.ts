import type { Crop, DetectionResult } from "@knurl/detector-onnx";
import { boardSquare } from "../training/square";
import { ringIn } from "./photo";
import type { Grey } from "./change";
import { Stillness, TurnWatch, type Look, type Tip } from "./turnWatch";

/** A picture that is drawn and not kept yet. */
export interface Shot {
  /** How sharp it is, next to another one of the same. */
  sharp: number;
}
export interface Hands {
  /**
   * The newest picture of the camera, small and grey. `square`: all of it as a part of the picture's width, so that it stays
   * the same when the camera gives another size.
   */
  grey: (square: Crop) => Grey | null;
  /** Draws the camera's picture as it is now, as large as it is. `seen`: what the model saw in it just before. */
  shoot: (square: Crop, seen: DetectionResult) => Shot;
  /** Of the empty board, from where the phone stands. */
  empty: (shot: Shot) => void;
  /** `instead`: of the last one of this turn. */
  kept: (turn: number, shot: Shot, instead: boolean) => void;
  sound: (of: "picture" | "turn" | "lost") => void;
  /** The darts of this turn are out, or somebody said so. */
  over: (turn: number) => void;
}

/**
 * - "waits": for an empty board that is still. `darts`: there seem to be darts in it.
 * - "throws": `ready`: there is a picture of all that is in it, so the next dart can come.
 * - "lost": the board isn't in view.
 */
export type TurnsState =
  { is: "waits"; darts: boolean } | { is: "throws"; ready: boolean } | { is: "lost"; was: "waits" | "throws" };

/** The square is another one when it moved or grew by this part of it, in so many looks. */
const MOVED = { part: 0.04, looks: 3 };
const LOST_MS = 6000;
/** So many looks without a dart before the board is empty. */
const EMPTY_LOOKS = 3;
/** So long the model says that there are darts, before the page does. */
const DARTS_MS = 2000;
/** A second try has to be clearly sharper: otherwise the first one has less chance of something that came after it. */
const SHARPER = 1.05;

const tipsOf = (r: DetectionResult): Tip[] =>
  [...r.darts, ...r.others].map(({ boardX, boardY }) => ({ boardX, boardY }));

/** The turns after each other, without anybody at the phone. */
export class Turns {
  state: TurnsState = { is: "waits", darts: false };
  private readonly listeners = new Set<() => void>();
  private square: Crop | null = null;
  /** The shortest side of the double ring in the camera's pixels, in the last look that found the board. */
  ring: number | null = null;
  private moved = 0;
  private still = new Stillness();
  private watch: TurnWatch | null = null;
  private first: Shot | null = null;
  /** The newest without anything new in it. It counts once the darts come out. */
  private aside: { shot: Shot; at: number } | null = null;
  private lastAt = -Infinity;
  private emptyLooks: DetectionResult[] = [];
  private dartsSince: number | null = null;
  private seenAt: number | null = null;
  private hasEmpty: boolean;
  private saidEmpty = false;

  constructor(
    private readonly hands: Hands,
    public turn: number,
    /** There is a picture of the empty board from here already. */
    hasEmpty = false,
  ) {
    this.hasEmpty = hasEmpty;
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
    if (!this.square) return;
    const grey = this.hands.grey(this.square);
    if (!grey) return;
    if (this.watch) this.watch.picture(grey, at);
    else this.still.add(grey, at);
    if (this.watch && this.state.is === "throws") this.say({ is: "throws", ready: !this.watch.isBusy });
  }

  /** What the model found in its picture of `at`. */
  look(r: DetectionResult, at: number): void {
    this.seenAt ??= at;
    if (!r.boardFound) {
      this.emptyLooks = [];
      if (at - this.seenAt >= LOST_MS && this.state.is !== "lost") {
        this.hands.sound("lost");
        this.say({ is: "lost", was: this.watch ? "throws" : "waits" });
      }
      this.watch?.look({ at, boardFound: false, darts: [], others: [] });
      return;
    }
    this.seenAt = at;
    if (this.state.is === "lost") this.say(this.watch ? { is: "throws", ready: false } : { is: "waits", darts: false });
    if (this.isElsewhere(r)) return;
    // What is drawn now has to be what the model saw: only when nothing moved since.
    const grey = this.hands.grey(this.square!);
    if (!grey || !(this.watch?.still ?? this.still).isAs(grey)) return;
    if (this.watch) this.follow(this.watch, r, at);
    else this.begin(r, at);
  }

  /** Whether the phone was moved. While something moves nobody knows: an arm can hide a part of the board. */
  private isElsewhere(r: DetectionResult): boolean {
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
    if (this.moved < MOVED.looks) return false;
    this.square = next;
    this.moved = 0;
    this.still.forget();
    this.emptyLooks = [];
    if (this.watch?.pictures === 0) this.watch = null;
    this.watch?.moved();
    if (!this.watch) this.say({ is: "waits", darts: false });
    return true;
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
      if (at - this.dartsSince >= DARTS_MS) this.say({ is: "waits", darts: true });
      return;
    }
    this.dartsSince = null;
    this.emptyLooks.push(r);
    if (this.emptyLooks.length >= EMPTY_LOOKS) this.start(grey, r, at);
  }

  private start(grey: Grey, r: DetectionResult, at: number): void {
    if (!this.hasEmpty) {
      this.hands.empty(this.hands.shoot(this.square!, r));
      this.hasEmpty = true;
    }
    this.watch = new TurnWatch({ grey, tips: this.emptyLooks.flatMap(tipsOf) }, this.still, at);
    this.emptyLooks = [];
    this.dartsSince = null;
    this.saidEmpty = false;
    this.say({ is: "throws", ready: true });
  }

  /** Somebody says that the board is empty, whatever the model sees in it. With its next look. */
  isEmpty(): void {
    this.saidEmpty = true;
  }

  private follow(watch: TurnWatch, r: DetectionResult, at: number): void {
    const look: Look = {
      at,
      boardFound: true,
      darts: tipsOf({ ...r, others: [] }),
      others: tipsOf({ ...r, darts: [] }),
    };
    const says = watch.look(look);
    if (this.first && says?.is !== "take") this.first = null;
    if (!says) return;
    if (says.is === "over") return this.end(true);
    if (says.is === "keep") {
      this.aside = { shot: this.hands.shoot(this.square!, r), at };
      return;
    }
    if (!says.again) {
      this.first = this.hands.shoot(this.square!, r);
      this.lastAt = at;
      this.hands.kept(this.turn, this.first, false);
      this.hands.sound("picture");
    } else if (this.first) {
      const second = this.hands.shoot(this.square!, r);
      if (second.sharp > SHARPER * this.first.sharp) this.hands.kept(this.turn, second, true);
      this.first = null;
    }
  }

  /** Somebody presses Next turn, or stops. */
  end(byItself = false): void {
    // A dart that nothing saw is only in the last picture from before somebody came.
    if (this.aside && this.aside.at > this.lastAt) this.hands.kept(this.turn, this.aside.shot, true);
    this.aside = this.first = this.watch = null;
    this.lastAt = -Infinity;
    const { turn } = this;
    this.turn++;
    this.emptyLooks = [];
    if (byItself) this.hands.sound("turn");
    this.say({ is: "waits", darts: false });
    this.hands.over(turn);
  }

  get hasPictures(): boolean {
    return (this.watch?.pictures ?? 0) > 0;
  }
}
