/**
 * Dart detector: runs the Knurl keypoint model with ONNX Runtime Web and turns its
 * output into calibration points, dart positions and segments.
 */
import type * as OrtNs from "onnxruntime-web";
import {
  applyHomography,
  boardView,
  type BoardView,
  CALIBRATION_MM,
  homography,
  isBoard,
  type Point,
  type Segment,
  segmentAt,
  segmentValue,
} from "./board";

export interface Crop {
  /** Top-left corner and side length of the square region fed to the model, in frame pixels. */
  x: number;
  y: number;
  size: number;
}

export interface CalibrationPoint extends Point {
  confidence: number;
}

export interface Dart extends Point {
  /** Position on the board in mm, bull at the origin, y downwards. */
  boardX: number;
  boardY: number;
  /** "S20", "D16", "T19", "SB", "DB" or "MISS". */
  segment: Segment;
  score: number;
  confidence: number;
}

export interface DetectionResult {
  /** Top (5/20 wire), bottom (17/3), left (8/11), right (13/6), in frame pixels. */
  calibration: CalibrationPoint[];
  /** True when all four calibration points were found with enough confidence, where a board can have them. */
  boardFound: boolean;
  /** Dart tips, most confident first. Empty when the board was not found. */
  darts: Dart[];
  crop: Crop;
  /** How the camera sees the board; null when it was not found. */
  view: BoardView | null;
  /** Model run time and total time (crop + preprocess + model + decode), in ms. */
  inferenceMs: number;
  totalMs: number;
}

export type Frame = HTMLVideoElement | HTMLCanvasElement | HTMLImageElement | ImageBitmap | OffscreenCanvas;

export interface DetectorOptions {
  /** URL or bytes of the ONNX model. */
  model: string | ArrayBuffer | Uint8Array;
  /** The onnxruntime-web module (pass it in so the app controls the version and WASM paths). */
  ort: typeof OrtNs;
  /** Tried in order; defaults to ["webgpu", "wasm"]. */
  executionProviders?: string[];
  /** Model input side in pixels; must match the exported model (model.json `input.shape`). Default 640. */
  inputSize?: number;
  dartThreshold?: number;
  calibrationThreshold?: number;
  maxDarts?: number;
  /**
   * Reuse the crop around the board found in the previous call, so a fixed camera
   * needs one model pass per frame instead of up to two. Off by default, which keeps
   * detect() stateless: each result depends only on the frame passed in.
   */
  trackBoard?: boolean;
  /** Run the model once on a blank image during create() so the first detect() is fast. Default true. */
  warmup?: boolean;
}

const STRIDE = 4;
/**
 * Distance from board centre to the calibration points as a fraction of the crop
 * side in the training crops. Used to size the next crop from a found board.
 */
const CAL_RADIUS_IN_CROP = 0.377;
/**
 * How much the middle of the picture is enlarged for an extra look when the centred square shows no board: a board
 * that is small in the picture, or narrow because the phone stands to the side, is too small for the model there.
 */
const EXTRA_LOOKS = [1.5, 2];

export class Detector {
  readonly backend: string;
  private lastCrop: Crop | null = null;
  private nextLook = 0;
  private canvas: OffscreenCanvas | HTMLCanvasElement;
  private ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
  private input: Float32Array;
  private ort: typeof OrtNs;
  private session: OrtNs.InferenceSession;
  private size: number;
  private dartThreshold: number;
  private calThreshold: number;
  private maxDarts: number;
  private trackBoard: boolean;

  private constructor(
    ort: typeof OrtNs,
    session: OrtNs.InferenceSession,
    backend: string,
    size: number,
    dartThreshold: number,
    calThreshold: number,
    maxDarts: number,
    trackBoard: boolean,
  ) {
    this.trackBoard = trackBoard;
    this.ort = ort;
    this.session = session;
    this.size = size;
    this.dartThreshold = dartThreshold;
    this.calThreshold = calThreshold;
    this.maxDarts = maxDarts;
    this.backend = backend;
    this.canvas =
      typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(size, size)
        : Object.assign(document.createElement("canvas"), { width: size, height: size });
    const ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("2D canvas not available");
    this.ctx = ctx as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
    this.input = new Float32Array(3 * size * size);
  }

  static async create(o: DetectorOptions): Promise<Detector> {
    const eps = o.executionProviders ?? ["webgpu", "wasm"];
    const model = typeof o.model === "string" ? await fetchModel(o.model) : new Uint8Array(o.model);
    let lastErr: unknown;
    for (const ep of eps) {
      if (ep === "webgpu" && !(globalThis.navigator as Navigator & { gpu?: unknown })?.gpu) continue;
      try {
        const session = await o.ort.InferenceSession.create(model, {
          executionProviders: [ep],
          graphOptimizationLevel: "all",
        });
        const size = o.inputSize ?? 640;
        if (o.warmup ?? true) {
          // The first run compiles GPU shaders (seconds on WebGPU); do it now, and fall
          // back to the next provider if this one cannot actually run the model.
          const zeros = new o.ort.Tensor("float32", new Float32Array(3 * size * size), [1, 3, size, size]);
          await session.run({ image: zeros });
        }
        return new Detector(
          o.ort,
          session,
          ep,
          size,
          o.dartThreshold ?? 0.3,
          o.calibrationThreshold ?? 0.2,
          o.maxDarts ?? 3,
          o.trackBoard ?? false,
        );
      } catch (e) {
        lastErr = e;
      }
    }
    throw new Error(`no execution provider worked (${eps.join(", ")}): ${String(lastErr)}`);
  }

  /** Forget the tracked crop (only used with trackBoard), e.g. after the phone was moved. */
  resetCrop(): void {
    this.lastCrop = null;
  }

  /**
   * Detect the board and darts in a frame.
   *
   * With an explicit crop, the model sees exactly that square. Otherwise it first looks
   * at the centred square of the frame (or the tracked crop, with trackBoard). If the
   * centred square shows no board, it looks again at an enlarged middle: at each of
   * EXTRA_LOOKS, or with trackBoard at one of them per frame, in turn. If the board it
   * finds is off-centre or not at the scale the model was trained on, it runs one more
   * pass on a square fitted to the board, and only that result counts.
   */
  async detect(frame: Frame, opts: { crop?: Crop } = {}): Promise<DetectionResult> {
    const t0 = performance.now();
    if (opts.crop) {
      const r = await this.runOnce(frame, opts.crop);
      return { ...r, totalMs: performance.now() - t0 };
    }
    const { width, height } = frameSize(frame);
    const square = centreSquare(width, height);
    const tracked = this.trackBoard ? this.lastCrop : null;
    const extra = this.trackBoard ? [EXTRA_LOOKS[this.nextLook]!] : EXTRA_LOOKS;
    let r = await this.look(frame, tracked ?? square);
    let inferenceMs = r.inferenceMs;
    for (const zoom of tracked ? [] : extra) {
      if (r.boardFound) break;
      r = await this.look(frame, enlarged(square, zoom));
      inferenceMs += r.inferenceMs;
      if (!r.boardFound) this.nextLook = (this.nextLook + 1) % EXTRA_LOOKS.length;
    }
    if (this.trackBoard) this.lastCrop = r.boardFound ? nextCrop(r.calibration, width, height) : null;
    return { ...r, inferenceMs, totalMs: performance.now() - t0 };
  }

  /**
   * Look at a square of the frame. A board that doesn't fit it well is looked at again in a square of its own, and
   * that look decides: a board that isn't there from closer up was a mistake.
   */
  private async look(frame: Frame, crop: Crop): Promise<DetectionResult> {
    const first = await this.runOnce(frame, crop);
    if (!first.boardFound) return first;
    const { width, height } = frameSize(frame);
    const fitted = nextCrop(first.calibration, width, height);
    if (cropsClose(crop, fitted)) return first;
    const second = await this.runOnce(frame, fitted);
    return { ...second, inferenceMs: first.inferenceMs + second.inferenceMs };
  }

  private async runOnce(frame: Frame, crop: Crop): Promise<DetectionResult> {
    const t0 = performance.now();
    const s = this.size;
    this.ctx.fillStyle = "#000";
    this.ctx.fillRect(0, 0, s, s);
    this.ctx.drawImage(frame, crop.x, crop.y, crop.size, crop.size, 0, 0, s, s);
    const px = this.ctx.getImageData(0, 0, s, s).data;
    const plane = s * s;
    for (let i = 0, j = 0; i < plane; i++, j += 4) {
      this.input[i] = px[j]! / 255;
      this.input[i + plane] = px[j + 1]! / 255;
      this.input[i + 2 * plane] = px[j + 2]! / 255;
    }
    const t1 = performance.now();
    const out = await this.session.run({ image: new this.ort.Tensor("float32", this.input, [1, 3, s, s]) });
    if (!out.peaks || !out.offsets) throw new Error("model must output peaks and offsets");
    const peaks = (await out.peaks.getData()) as Float32Array;
    const offsets = (await out.offsets.getData()) as Float32Array;
    const inferenceMs = performance.now() - t1;
    const result = decodeOutputs(
      peaks,
      offsets,
      s / STRIDE,
      crop.size / s,
      crop,
      this.dartThreshold,
      this.calThreshold,
      this.maxDarts,
    );
    const { width, height } = frameSize(frame);
    const view = result.boardFound ? boardView(result.calibration, width, height) : null;
    return { ...result, crop, view, inferenceMs, totalMs: performance.now() - t0 };
  }

  async dispose(): Promise<void> {
    await this.session.release();
  }
}

async function fetchModel(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`could not load the model from ${url}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

function frameSize(f: Frame): { width: number; height: number } {
  if (typeof HTMLVideoElement !== "undefined" && f instanceof HTMLVideoElement)
    return { width: f.videoWidth, height: f.videoHeight };
  if (typeof HTMLImageElement !== "undefined" && f instanceof HTMLImageElement)
    return { width: f.naturalWidth, height: f.naturalHeight };
  return { width: (f as HTMLCanvasElement).width, height: (f as HTMLCanvasElement).height };
}

/** True when two crops are within ~10% of each other in size and position. */
export function cropsClose(a: Crop, b: Crop): boolean {
  const ratio = a.size / b.size;
  const shift = Math.hypot(a.x + a.size / 2 - (b.x + b.size / 2), a.y + a.size / 2 - (b.y + b.size / 2)) / b.size;
  return ratio > 0.9 && ratio < 1.1 && shift < 0.05;
}

export function centreSquare(w: number, h: number): Crop {
  const size = Math.min(w, h);
  return { x: (w - size) / 2, y: (h - size) / 2, size };
}

/** The middle of a square, `zoom` times enlarged. */
function enlarged(c: Crop, zoom: number): Crop {
  const size = c.size / zoom;
  return { x: c.x + (c.size - size) / 2, y: c.y + (c.size - size) / 2, size };
}

/**
 * Square crop around a found board, scaled to match the training crops. It fits the longest radius: from the side the
 * board is a narrow oval, and a crop for the average radius would cut off its top and bottom.
 */
export function nextCrop(cal: Point[], fw: number, fh: number): Crop {
  const h = homography(CALIBRATION_MM, cal);
  const c = h
    ? applyHomography(h, { x: 0, y: 0 })
    : { x: cal.reduce((a, p) => a + p.x, 0) / 4, y: cal.reduce((a, p) => a + p.y, 0) / 4 };
  const r = Math.max(...cal.map((p) => Math.hypot(p.x - c.x, p.y - c.y)));
  const size = Math.min(Math.max(r / CAL_RADIUS_IN_CROP, 64), Math.max(fw, fh) * 1.5);
  return { x: c.x - size / 2, y: c.y - size / 2, size };
}

/** Turn raw model outputs (peaks: 5 x g x g, offsets: 2 x g x g) into a result in frame pixels. */
export function decodeOutputs(
  peaks: Float32Array,
  offsets: Float32Array,
  g: number,
  scale: number,
  crop: Crop,
  dartThreshold: number,
  calThreshold: number,
  maxDarts: number,
): Omit<DetectionResult, "crop" | "view" | "inferenceMs" | "totalMs"> {
  const plane = g * g;
  const toFrame = (idx: number): Point => {
    const y = Math.floor(idx / g);
    const x = idx - y * g;
    return {
      x: crop.x + (x + offsets[idx]!) * STRIDE * scale,
      y: crop.y + (y + offsets[plane + idx]!) * STRIDE * scale,
    };
  };
  const calibration: CalibrationPoint[] = [];
  for (let c = 0; c < 4; c++) {
    let best = 0;
    let bi = 0;
    for (let i = c * plane, e = i + plane; i < e; i++) {
      const v = peaks[i]!;
      if (v > best) {
        best = v;
        bi = i - c * plane;
      }
    }
    calibration.push({ ...toFrame(bi), confidence: best });
  }
  const boardFound = calibration.every((p) => p.confidence >= calThreshold) && isBoard(calibration);
  const h = boardFound ? homography(calibration, CALIBRATION_MM) : null;
  const darts: Dart[] = [];
  if (h) {
    const cand: [number, number][] = [];
    for (let i = 0, o = 4 * plane; i < plane; i++) {
      const v = peaks[o + i]!;
      if (v >= dartThreshold) cand.push([v, i]);
    }
    cand.sort((a, b) => b[0] - a[0]);
    for (const [conf, idx] of cand.slice(0, maxDarts)) {
      const p = toFrame(idx);
      const b = applyHomography(h, p);
      const segment = segmentAt(b.x, b.y);
      darts.push({ ...p, boardX: b.x, boardY: b.y, segment, score: segmentValue(segment), confidence: conf });
    }
  }
  return { calibration, boardFound: h !== null, darts };
}
