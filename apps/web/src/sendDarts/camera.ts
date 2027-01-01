import type { Crop, DetectionResult, Point } from "@knurl/detector-onnx";
import { cameraModelDetector, type CameraModelDetector } from "../cameraModel";
import type { FrameSize } from "../cameraPicture";
import { currentModel } from "../whichModel";
import { SIDE, type Grey } from "./change";
import type { Seen } from "./kept";
import { cut, inCut, jpegOf } from "./photo";
import type { Hands, Shot, Turns } from "./turns";

/** So often the small picture is compared. */
const TICK_MS = 120;
/** How sharp a picture is, is measured in its middle: there are wires everywhere. */
const SHARP_SIDE = 320;
/**
 * The short side of what the model looks at. A board that needs 4K to be 500 pixels high is then as large as the model
 * wants it, and the copy takes 15 MB in place of 33.
 */
export const LOOKS_AT = 1440;

type OnLook = (r: DetectionResult, at: number) => void;

/** The counting model, for a photo and then for the camera. It is loaded once, without the model that checks the 20. */
export class Eye {
  private onLook: OnLook | null = null;
  private at = 0;
  /** One at a time. Returns how to stop. */
  watch(onLook: OnLook): () => void {
    this.onLook = onLook;
    return () => {
      if (this.onLook === onLook) this.onLook = null;
    };
  }
  readonly detector: CameraModelDetector = cameraModelDetector(
    () => undefined,
    (r, video) => this.onLook?.(scaled(r, { width: video.videoWidth, height: video.videoHeight }), this.at),
    // The picture is copied right after this, however long the answer takes.
    () => (this.at = performance.now()),
    ...([undefined, undefined, null, undefined, undefined, LOOKS_AT] as const),
  );
}

/** The model looked at a smaller copy. This is where everything is in the picture itself. */
export function scaled(r: DetectionResult, frame: FrameSize): DetectionResult {
  const by = frame.width / r.frame.width;
  if (!(by > 0) || by === 1) return r;
  const larger = <P extends Point>(p: P): P => ({ ...p, x: p.x * by, y: p.y * by });
  const { x, y, size } = r.crop;
  return {
    ...r,
    frame,
    crop: { x: x * by, y: y * by, size: size * by },
    calibration: r.calibration.map(larger),
    darts: r.darts.map(larger),
    others: r.others.map(larger),
  };
}

const canvasOf = (side: number) => Object.assign(document.createElement("canvas"), { width: side, height: side });

/** What the model saw, in the pixels of the picture that is cut out. */
export const seenIn = (r: DetectionResult, square: Crop): Seen => ({
  board: r.boardFound ? r.calibration.map(({ x, y, confidence }) => inCut({ x, y, confidence }, square)) : null,
  tips: r.darts.slice(0, 20).map(({ x, y, segment, confidence }) => inCut({ x, y, segment, confidence }, square)),
  model: currentModel().file,
  from: { width: Math.round(r.frame.width), height: Math.round(r.frame.height) },
});

interface Drawn extends Shot {
  /** Only the file stays: a picture that isn't packed takes up to 19 MB. */
  jpeg: Promise<ArrayBuffer>;
  seen: Seen;
  at: number;
}

/** How much changes from one pixel to the next. */
function sharpness(canvas: HTMLCanvasElement, small: CanvasRenderingContext2D): number {
  const from = Math.max(0, (canvas.width - SHARP_SIDE) / 2);
  small.drawImage(canvas, from, from, SHARP_SIDE, SHARP_SIDE, 0, 0, SHARP_SIDE, SHARP_SIDE);
  const { data } = small.getImageData(0, 0, SHARP_SIDE, SHARP_SIDE);
  let sum = 0;
  const line = 4 * SHARP_SIDE;
  // Green alone is enough, and it has the least noise.
  for (let i = line + 5; i < data.length - line; i += 4)
    sum += (4 * data[i]! - data[i - 4]! - data[i + 4]! - data[i - line]! - data[i + line]!) ** 2;
  return sum / (SHARP_SIDE * SHARP_SIDE);
}

type Picture = { jpeg: ArrayBuffer; seen: Seen; at: number };
interface Keeps {
  empty: (turn: number, picture: Picture) => Promise<void>;
  ofTurn: (turn: number, picture: Picture, instead: boolean) => Promise<void>;
  sound: Hands["sound"];
  over: (turn: number) => void;
  /** The phone can't keep more. */
  failed: () => void;
}

/**
 * What the turns need of this browser: its camera, and a place to draw. A whole picture of a 4K camera takes 33 MB, and an
 * iPhone closes a page that needs too much. So it follows the board in a small picture, and only draws the square around the
 * board in large when something new stands still. There is one canvas for that.
 */
export class Camera implements Hands {
  private readonly small = canvasOf(SIDE).getContext("2d", { willReadFrequently: true });
  private readonly piece = canvasOf(SHARP_SIDE).getContext("2d", { willReadFrequently: true });
  private readonly large = canvasOf(1);
  /** One after another, in the order in which they were made. */
  private work: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | undefined;
  private unwatch: (() => void) | undefined;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly keeps: Keeps,
  ) {}

  start(turns: Turns, eye: Eye): void {
    this.timer = setInterval(() => {
      if (document.visibilityState === "visible") turns.tick(performance.now());
    }, TICK_MS);
    const unwatch = eye.watch((r, at) => turns.look(r, at));
    const back = () => document.visibilityState === "visible" && turns.interrupted(performance.now());
    document.addEventListener("visibilitychange", back);
    this.unwatch = () => {
      unwatch();
      document.removeEventListener("visibilitychange", back);
    };
  }

  /** Waits until all that was made is kept. */
  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.unwatch?.();
    await this.work;
    for (const canvas of [this.large, this.small?.canvas, this.piece?.canvas])
      if (canvas) canvas.width = canvas.height = 0;
  }

  /** In the camera's pixels of now. */
  private pixels({ x, y, size }: Crop): Crop {
    const { videoWidth: width } = this.video;
    return { x: x * width, y: y * width, size: size * width };
  }

  grey(square: Crop): Grey | null {
    const { small, video } = this;
    if (!small || !video.videoWidth) return null;
    const { x, y, size } = this.pixels(square);
    small.imageSmoothingQuality = "medium";
    small.drawImage(video, x, y, size, size, 0, 0, SIDE, SIDE);
    const { data } = small.getImageData(0, 0, SIDE, SIDE);
    const out = new Float32Array(SIDE * SIDE);
    for (let i = 0; i < out.length; i++) out[i] = 0.3 * data[4 * i]! + 0.6 * data[4 * i + 1]! + 0.1 * data[4 * i + 2]!;
    return out;
  }

  shoot(square: Crop, seen: DetectionResult): Drawn {
    const pixels = this.pixels(square);
    const canvas = cut(this.video, pixels, this.large);
    // The canvas is copied at once, so the next picture can be drawn in it.
    const jpeg = jpegOf(canvas);
    jpeg.catch(() => undefined);
    const sharp = this.piece ? sharpness(canvas, this.piece) : 1;
    return { jpeg, seen: seenIn(seen, pixels), at: Date.now(), sharp, side: canvas.width };
  }

  empty(turn: number, shot: Shot): void {
    this.keep(shot as Drawn, (picture) => this.keeps.empty(turn, picture));
  }
  kept(turn: number, shot: Shot, instead: boolean): void {
    this.keep(shot as Drawn, (picture) => this.keeps.ofTurn(turn, picture, instead));
  }
  private keep({ jpeg, seen, at }: Drawn, put: (p: Picture) => Promise<void>): void {
    this.work = this.work.then(async () => put({ jpeg: await jpeg, seen, at })).catch(() => this.keeps.failed());
  }

  sound: Hands["sound"] = (of) => this.keeps.sound(of);
  over(turn: number): void {
    // After its last picture.
    this.work = this.work.then(() => this.keeps.over(turn));
  }
}
