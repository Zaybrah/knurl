import type { Crop } from "@knurl/detector-onnx";
import manifest from "@knurl/detector-onnx/model.json";
import type { ServerMessage } from "@knurl/protocol";
import type { DetectorEvent } from "@knurl/protocol/detector";
import type { FrameSize } from "../cameraPicture";
import { PictureChooser, type Choice, type Hands, type Look, type Place, type Score } from "./chooser";
import type { Outbox } from "./outbox";
import { countWholeView } from "./phone";
import { boardSquare, pictureSide, toPicture, wholeSquare } from "./square";

const QUALITY = 0.9;
/** Without a board there are no points to compare: then a small grey copy of the frame says whether it is still. */
const SMALL = 32;
/** One of its dots changed: by more than what a camera's own noise does. */
const CHANGED = 24;
const CHANGED_PART = 0.01;
/** Two copies further apart than this say nothing. */
const COMPARE_WITHIN_MS = 3000;

/** The version of the app, as the server takes it. */
const APP = __KNURL_VERSION__.replace(/[^\w.-]/g, "-").slice(0, 40);

const canvasOf = (side: number) => Object.assign(document.createElement("canvas"), { width: side, height: side });

/** The visit someone changed with this, when that is the one that is being played. Not what a camera did itself. */
export function changedByPerson(m: ServerMessage, board?: number): Place | null {
  if (m.type !== "state" || !m.game || !m.cause) return null;
  const { command: c, by } = m.cause;
  const { config, summary } = m.game;
  // Nothing changed in this board when the other home did it, or is up.
  if (config.boards && (by.board !== board || config.boards[summary.currentPlayer] !== board)) return null;
  const turn = summary.turnIndex;
  const changed =
    c.type === "visit" ||
    c.type === "undo" ||
    (c.type === "throw" && c.source === "manual") ||
    (c.type === "correct" && (by.role !== "camera" || c.source === "manual") && c.turn === turn);
  return changed ? { game: m.game.id, turn } : null;
}

/**
 * Makes training pictures of what the camera model looks at. Everything here comes after the scoring, and an error goes
 * to `failed` and stops nothing. The pictures leave through the outbox.
 */
export class TrainingCamera {
  private readonly chooser: PictureChooser;
  private frame: CanvasImageSource | null = null;
  private canvas: HTMLCanvasElement | null = null;
  /** The last picture with all darts, for when they come out. */
  private aside: { canvas: HTMLCanvasElement; choice: Choice; square: Crop; deletes: number } | null = null;
  private small: { context: CanvasRenderingContext2D; before: Uint8ClampedArray | null; at: number } | null = null;
  private size: FrameSize = { width: 0, height: 0 };
  /** Goes up when saving is turned off: a picture that is still being made then is thrown away. */
  private round = 0;
  private allowed = false;
  /** Nothing may be made yet, but it goes on following the darts: see PictureChooser. */
  private follows = false;
  /**
   * Pictures from after the server's last message. By then this phone may be gone for the room, without knowing it: they
   * only go to the outbox once the server is heard again, and everyone is still told.
   */
  private unsure: ((told: boolean) => void)[] = [];
  /** Where this phone is, in a match between two homes. */
  private board: number | undefined;

  constructor(
    private readonly room: string,
    private readonly outbox: Pick<Outbox, "add" | "takes" | "deletes">,
    private readonly failed: (e: unknown) => void,
    /** Whether there may be another picture of the whole view, which then counts. */
    countWhole: () => boolean = countWholeView,
  ) {
    const hands: Hands = {
      take: (choice) => this.take(choice),
      keep: (choice) => this.keep(choice),
      takeKept: () => {
        const { aside } = this;
        if (aside) this.send(aside.canvas, aside.choice, aside.square, aside.deletes);
      },
      isStill: () => this.isStill(),
      countWhole,
    };
    this.chooser = new PictureChooser(hands);
  }

  /**
   * Whether pictures may be made now: only while everyone is told, and it can be turned off. `follows`: they can't yet,
   * but this phone hears of everything in the game, so it can keep up whose darts are in the board. Nothing is drawn then.
   */
  allow(allowed: boolean, follows = false): void {
    this.allowed = allowed;
    this.follows = follows;
    // At once: something can be seen before the next look.
    if (allowed) return;
    this.settle(false);
    this.guard(() => (follows ? this.chooser.follow() : this.chooser.pause()));
  }

  private settle(told: boolean): void {
    for (const settle of this.unsure.splice(0)) settle(told);
  }

  /** `frame`: exactly what the model looked at. The video itself has moved on by then. */
  look(look: Look, frame: CanvasImageSource | null, place: () => Score | null): void {
    this.guard(() => {
      if (!(this.allowed || this.follows) || !this.outbox.takes()) return this.chooser.pause();
      if (!frame) return;
      if (!this.allowed) return this.chooser.look(look, place(), performance.now(), false);
      this.frame = frame;
      this.size = look.frame;
      this.chooser.look(look, place(), performance.now());
    });
  }

  event(e: DetectorEvent): void {
    this.guard(() => this.chooser.event(e, performance.now()));
  }

  received(m: ServerMessage): void {
    if (m.type === "welcome") this.board = m.board;
    this.settle(true);
    this.guard(() => {
      const place = changedByPerson(m, this.board);
      if (place) this.chooser.person(place, performance.now());
    });
  }

  /** Saving was turned off. */
  discard(): void {
    this.round++;
    this.release();
  }

  /** Let go of every picture in memory, for when the camera stops. One that is being made still goes to the outbox. */
  release(): void {
    for (const canvas of [this.canvas, this.aside?.canvas, this.small?.context.canvas])
      if (canvas) canvas.width = canvas.height = 0;
    this.canvas = this.aside = this.small = this.frame = null;
  }

  private guard(work: () => void): void {
    try {
      work();
    } catch (e) {
      this.failed(e);
    }
  }

  private squareOf(choice: Choice): Crop | null {
    return choice.whole ? wholeSquare(choice.look.frame) : boardSquare(choice.look.calibration, choice.look.frame);
  }

  private draw(canvas: HTMLCanvasElement | null, square: Crop): HTMLCanvasElement {
    const side = pictureSide(square);
    const to = canvas ?? canvasOf(side);
    if (to.width !== side) to.width = to.height = side;
    const context = to.getContext("2d");
    if (!context) throw new Error("No canvas for a training picture");
    context.drawImage(this.frame!, square.x, square.y, square.size, square.size, 0, 0, side, side);
    return to;
  }

  private take(choice: Choice): void {
    const square = this.squareOf(choice);
    if (!square) return;
    this.canvas = this.draw(this.canvas, square);
    this.send(this.canvas, choice, square, this.outbox.deletes());
  }

  private keep(choice: Choice): void {
    const square = this.squareOf(choice);
    if (!square) return;
    const canvas = this.draw(this.aside?.canvas ?? null, square);
    this.aside = { canvas, choice, square, deletes: this.outbox.deletes() };
  }

  /** `deletes`: the phone's number when the picture was drawn. Someone may delete everything before it is sent. */
  private send(canvas: HTMLCanvasElement, choice: Choice, square: Crop, deletes: number): void {
    const { why, game, turn, dart, whole, moved, look } = choice;
    const at = Date.now() - Math.round(performance.now() - choice.at);
    const { round } = this;
    const told = new Promise<boolean>((resolve) => this.unsure.push(resolve));
    // The canvas is copied at once, so the next picture can be drawn in it.
    canvas.toBlob(
      (blob) => {
        if (!blob) return this.failed(new Error("A training picture couldn't be made"));
        blob
          .arrayBuffer()
          .then(async (jpeg) => {
            if (!(await told) || round !== this.round) return;
            return this.outbox.add({
              info: {
                ...{
                  room: this.room,
                  ...(this.board && { atBoard: this.board }),
                  game,
                  turn,
                  ...(dart !== undefined && { dart }),
                  why,
                  moved,
                  deletes,
                },
                // Every picture of the whole view goes without points: that is how the owner finds them.
                board: whole
                  ? null
                  : look.calibration.map(({ x, y, confidence }) => toPicture({ x, y, confidence }, square)),
                tips: whole
                  ? []
                  : look.darts.map(({ x, y, segment, confidence }) => toPicture({ x, y, segment, confidence }, square)),
                ...{ model: manifest.file, app: APP },
              },
              at,
              jpeg,
            });
          })
          .catch(this.failed);
      },
      "image/jpeg",
      QUALITY,
    );
  }

  private isStill(): boolean {
    if (!this.small) {
      const context = canvasOf(SMALL).getContext("2d", { willReadFrequently: true });
      if (!context) return false;
      this.small = { context, before: null, at: 0 };
    }
    const { context, before, at } = this.small;
    const { x, y, size } = wholeSquare(this.size);
    context.drawImage(this.frame!, x, y, size, size, 0, 0, SMALL, SMALL);
    const now = context.getImageData(0, 0, SMALL, SMALL).data;
    Object.assign(this.small, { before: now, at: performance.now() });
    if (!before || performance.now() - at > COMPARE_WITHIN_MS) return false;
    let changed = 0;
    const grey = (d: Uint8ClampedArray, i: number) => (d[i]! + d[i + 1]! + d[i + 2]!) / 3;
    for (let i = 0; i < now.length; i += 4) if (Math.abs(grey(now, i) - grey(before, i)) > CHANGED) changed++;
    return changed <= CHANGED_PART * SMALL * SMALL;
  }
}
