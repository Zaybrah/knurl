import { applyHomography, CALIBRATION_MM, homography, type Crop, type DetectionResult } from "@knurl/detector-onnx";
import type { Point } from "@knurl/rules";

/** How light the board is, from 0 to 255: its light segments, its dark ones, and how much the picture trembles. */
export interface Light {
  light: number;
  dark: number;
  noise: number;
  /** The darkest part of the number ring, between the numbers. Null when too little of it is in the picture. */
  black: number | null;
}

/** The size of the picture that the model gets. The figures belong to it: another size gives another noise. */
const SIDE = 640;
const EVERY_MS = 10_000;
/** Before a game people are still putting the phone in its place. */
const TIP_EVERY_MS = 1000;
/** When it didn't work: the board moved, or somebody was in front of it. */
const AGAIN_MS = 1000;
/** Two pictures further apart than this don't belong together. */
const TOGETHER_MS = 2000;
/** The board moved between the two, in pixels of what the model gets. Its points tremble by less. */
const MOVED_PX = 3;
/** With fewer of the 120 places of each kind in the picture it says too little. */
const ENOUGH = 60;
/** The middle change between two pictures, for the spread of the noise in one of them. */
const SPREAD = 0.954;

/** 120 places in the dark segments and 120 in the light ones, in mm from the bull. Not near a wire, and not in a ring. */
const PLACES = [40, 60, 80, 120, 135, 150].flatMap((r) =>
  Array.from({ length: 20 }, (_, k) =>
    [-4, 4].map((d) => {
      const a = ((18 * k + d) * Math.PI) / 180;
      // The 20 is dark, the 1 is light, and so on.
      return { x: r * Math.sin(a), y: -r * Math.cos(a), isLight: k % 2 === 1 };
    }),
  ).flat(),
);

/** Between the numbers, where most boards are black. */
const RING = [180, 190, 200].flatMap((r) =>
  Array.from({ length: 20 }, (_, k) => {
    const a = ((18 * k + 9) * Math.PI) / 180;
    return { x: r * Math.sin(a), y: -r * Math.cos(a) };
  }),
);
/** With fewer of the 60 places in the ring in the picture it says too little. */
const ENOUGH_RING = 20;

/** Not the average: then a few darts, a shadow or a logo don't matter. */
function middle(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
}

/** `now` and `before`: RGBA of the same part of two pictures, `side` pixels wide. */
export function lightOf(
  now: Uint8ClampedArray,
  before: Uint8ClampedArray,
  side: number,
  toPixel: (mm: Point) => Point,
): Light | null {
  const grey = (p: Uint8ClampedArray, i: number) => 0.299 * p[i]! + 0.587 * p[i + 1]! + 0.114 * p[i + 2]!;
  const indexOf = (place: Point): number | null => {
    const at = toPixel(place);
    const [x, y] = [Math.round(at.x), Math.round(at.y)];
    return x < 0 || y < 0 || x >= side || y >= side ? null : 4 * (y * side + x);
  };
  const [light, dark, change]: number[][] = [[], [], []];
  for (const place of PLACES) {
    const i = indexOf(place);
    if (i === null) continue;
    const value = grey(now, i);
    (place.isLight ? light! : dark!).push(value);
    change!.push(Math.abs(value - grey(before, i)));
  }
  if (light!.length < ENOUGH || dark!.length < ENOUGH) return null;
  const ring = RING.flatMap((place) => {
    const i = indexOf(place);
    return i === null ? [] : [grey(now, i)];
  }).sort((a, b) => a - b);
  return {
    light: middle(light!),
    dark: middle(dark!),
    noise: middle(change!) / SPREAD,
    // Not the very darkest: that can be one bad pixel.
    black: ring.length < ENOUGH_RING ? null : ring[Math.floor(ring.length / 10)]!,
  };
}

type Draw = (frame: CanvasImageSource, crop: Crop) => Uint8ClampedArray | null;

/** The part of the picture that the model got, in the size in which it got it. */
function drawing(): Draw {
  let context: CanvasRenderingContext2D | null = null;
  return (frame, { x, y, size }) => {
    if (!context) {
      const canvas = Object.assign(document.createElement("canvas"), { width: SIDE, height: SIDE });
      context = canvas.getContext("2d", { willReadFrequently: true });
    }
    if (!context) return null;
    context.fillStyle = "#000";
    context.fillRect(0, 0, SIDE, SIDE);
    context.drawImage(frame, x, y, size, size, 0, 0, SIDE, SIDE);
    return context.getImageData(0, 0, SIDE, SIDE).data;
  };
}

type Seen = Pick<DetectionResult, "boardFound" | "calibration" | "crop" | "frame">;

/**
 * Measures the light on the board about every ten seconds, from two pictures that the model looked at anyway. For the
 * camera log, to find out later when it is too dark for the camera. With `forTip` about every second, for the tip about a
 * lamp that shines into the lens.
 */
export class LightMeter {
  private before: { data: Uint8ClampedArray; look: Seen; at: number } | null = null;
  private nextAt = -Infinity;
  private broken = false;

  constructor(
    private readonly draw: Draw = drawing(),
    private readonly failed: (e: unknown) => void = () => undefined,
    private readonly forTip = false,
  ) {}

  /** Someone changed a dart: something went wrong, so how the light is now says more than usual. */
  soon(): void {
    this.nextAt = -Infinity;
  }

  /** `frame`: exactly what the model looked at. `sure`: it knows which number is the 20. Otherwise light can be dark. */
  look(look: Seen, frame: CanvasImageSource | null, sure: boolean, at = performance.now()): Light | null {
    if (this.broken) return null;
    try {
      return this.next(look, frame, sure, at);
    } catch (e) {
      // It's only for the log and a tip: the camera goes on without it.
      this.broken = true;
      this.failed(e);
      return null;
    }
  }

  private next(look: Seen, frame: CanvasImageSource | null, sure: boolean, at: number): Light | null {
    const { before } = this;
    this.before = null;
    if (!frame || !sure || !look.boardFound) return null;
    if (!before) {
      if (at < this.nextAt) return null;
      const data = this.draw(frame, look.crop);
      if (data) this.before = { data, look, at };
      return null;
    }
    const measured = this.measure(before, look, frame, at);
    this.nextAt = at + (!measured ? AGAIN_MS : this.forTip ? TIP_EVERY_MS : EVERY_MS);
    return measured;
  }

  private measure(
    before: { data: Uint8ClampedArray; look: Seen; at: number },
    look: Seen,
    frame: CanvasImageSource,
    at: number,
  ): Light | null {
    const { crop, calibration: from } = before.look;
    const scale = SIDE / crop.size;
    const isSame = look.frame.width === before.look.frame.width && look.frame.height === before.look.frame.height;
    const moved = look.calibration.some((p, i) => Math.hypot(p.x - from[i]!.x, p.y - from[i]!.y) * scale > MOVED_PX);
    if (!isSame || moved || at - before.at > TOGETHER_MS) return null;
    const h = homography(CALIBRATION_MM, look.calibration);
    // The same part as the time before, or the two can't be compared.
    const now = this.draw(frame, crop);
    if (!h || !now) return null;
    const toPixel = (mm: Point) => {
      const { x, y } = applyHomography(h, mm);
      // What is outside the camera's picture is black in what the model gets.
      if (x < 0 || y < 0 || x >= look.frame.width || y >= look.frame.height) return { x: -1, y: -1 };
      return { x: (x - crop.x) * scale, y: (y - crop.y) * scale };
    };
    const light = lightOf(now, before.data, SIDE, toPixel);
    // Without any noise it was the same picture twice, or the phone smooths it all away. The tip doesn't need the noise.
    return light && (light.noise > 0 || this.forTip) ? light : null;
  }
}
