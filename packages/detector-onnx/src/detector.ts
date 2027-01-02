/**
 * Dart detector: runs the Knurl keypoint model with ONNX Runtime Web and turns its
 * output into calibration points, dart positions and segments.
 */
import type * as OrtNs from "onnxruntime-web";
import {
  applyHomography,
  CALIBRATION_MM,
  homography,
  isBoard,
  type Point,
  type Segment,
  segmentAt,
  segmentValue,
  slantOf,
} from "./board";
import { secondOpinion, type TwentyCheck } from "./second-opinion";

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
  /** Tips that don't count, most confident first: too weak to be sure of, or more than maxDarts. At most MAX_OTHERS. */
  others: Dart[];
  /** What ran the model: "webgpu" or "wasm". */
  backend: string;
  crop: Crop;
  /** The size of the frame, which all positions are in. */
  frame: { width: number; height: number };
  /**
   * It is another board than in the look before: it followed one outside the middle, and there is one in the middle, or it
   * went back to the one that it followed before.
   */
  other?: boolean;
  /**
   * With BoardChoice "sure" or "ours": this isn't where our board was, and that one hasn't been seen for a while. It is
   * another board, or somebody moved the phone. Only a person can say which: see takeThisBoard().
   */
  elsewhere?: boolean;
  /** Model run time and total time (crop + preprocess + model + decode), in ms. */
  inferenceMs: number;
  totalMs: number;
  /** Of a detect(). */
  times?: LookTimes;
  /** Another computer looked, and the last look took so long. */
  far?: FarTimes;
}

/** Where the time of a detect() went, in ms, of all its looks together. */
export interface LookTimes {
  /** Copying the frame, before totalMs begins. */
  copy: number;
  /** Making the model's input of it. */
  picture: number;
  network: number;
  /** Finding the points in what the network gives. */
  points: number;
}

/** In ms: making the picture that goes there, sending it and getting the answer back, opening it there, and the look. */
export interface FarTimes {
  make: number;
  send: number;
  open: number;
  look: number;
}

/** What a model finds in a square: the four points of the board, and the tips, the most confident first. */
export interface Found {
  calibration: CalibrationPoint[];
  tips: CalibrationPoint[];
}

/**
 * Has another computer look at this square of the picture. The points are in pixels of that picture. Null: it can't now, and
 * then this Detector looks itself. It only looks: which board is ours and where it was, this Detector remembers.
 */
export type LookThere = (picture: Frame, crop: Crop) => Promise<(Found & { far: FarTimes }) | null>;

/** Runs another model with the same input and output, wherever that is. The input may be used again after it. */
export type RunModel = (input: Float32Array) => Promise<{ peaks: Float32Array; offsets: Float32Array }>;

/** The last run in each ONNX Runtime. */
const lastRun = new WeakMap<object, Promise<unknown>>();
const broken = new WeakSet<object>();
/** Nothing can run in it any more: see alone(). */
export const isBroken = (ort: object): boolean => broken.has(ort);
/**
 * One run after another, of all models in this ONNX Runtime together, also when nobody waits for the one before any more:
 * on a graphics card two at once fail. And none after one that failed: on a graphics card the next one never ends, and the
 * page freezes with it (seen in 1.31.1). `breaks`: false for a start, because after that the processor can still do it.
 */
function alone<T>(ort: object, run: () => Promise<T>, breaks = true): Promise<T> {
  const mine = (lastRun.get(ort) ?? Promise.resolve()).then(() => {
    if (broken.has(ort)) throw new Error("ONNX Runtime broke before this");
    return run();
  });
  lastRun.set(
    ort,
    mine.catch(() => void (breaks && broken.add(ort))),
  );
  return mine;
}

/** Starts another model there, in the same line. Give it back with its release(). */
export const startIn = (ort: typeof OrtNs, model: Uint8Array, on: string): Promise<OrtNs.InferenceSession> =>
  alone(
    ort,
    () => ort.InferenceSession.create(model, { executionProviders: [on], graphOptimizationLevel: "all" }),
    false,
  );

/** That for a session of ONNX Runtime. */
export const runOf =
  (ort: typeof OrtNs, session: OrtNs.InferenceSession, size = 640): RunModel =>
  (input) =>
    alone(ort, async () => {
      const out = await session.run({ image: new ort.Tensor("float32", input, [1, 3, size, size]) });
      if (!out.peaks || !out.offsets) throw new Error("model must output peaks and offsets");
      return {
        peaks: (await out.peaks.getData()) as Float32Array,
        offsets: (await out.offsets.getData()) as Float32Array,
      };
    });

/** The model itself failed, and not something about the picture. */
export class ModelFailed extends Error {}
const saysSo =
  (run: RunModel): RunModel =>
  (input) =>
    run(input).catch((e: unknown) => {
      throw new ModelFailed(e instanceof Error ? e.message : String(e), { cause: e });
    });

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
  /**
   * The copy of a video's frame, which it looks at, has a short side of at most so many pixels. All positions are in that
   * copy, as `frame` says. For a video that is larger than the model needs: a copy of 4K takes 33 MB. Without it the copy is
   * as large as the frame.
   */
  keepAtMost?: number;
  /** Run the model once on a blank image during create() so the first detect() is fast. Default true. */
  warmup?: boolean;
}

/**
 * Which board it may take, with trackBoard: another one can hang beside it. "any": whichever it finds. "known": once it
 * knows one, only that one or one in the middle of the picture. "sure": the one it follows is ours, and one that is clearly
 * somewhere else isn't, unless the wrong one was there first: see `previous` and `aside`. "ours": that can't be any more.
 */
export type BoardChoice = "any" | "known" | "sure" | "ours";

/** Where a board was in a picture of this size, and when it was last seen there. */
interface BoardPlace {
  crop: Crop;
  width: number;
  height: number;
  at: number;
}

export interface DetectOptions {
  /** "any" without this. */
  board?: BoardChoice;
  /** Look at exactly this square. */
  crop?: Crop;
  /** Who looks instead of this Detector, for this picture. */
  there?: LookThere | undefined;
  /** Asked between the steps. Once it says true, detect() rejects, so no result comes in after a stop. */
  stopped?: () => boolean;
}

type Context2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

const STRIDE = 4;
/** Tips below this confidence are left out altogether. */
const WEAKEST = 0.1;
const MAX_OTHERS = 5;
/**
 * Distance from board centre to the calibration points as a fraction of the crop
 * side in the training crops. Used to size the next crop from a found board.
 */
const CAL_RADIUS_IN_CROP = 0.377;
/**
 * How much the middle of the picture is enlarged for an extra look when the centred square shows no board: a board
 * that is small in the picture, or narrow because the phone stands to the side, is too small for the model there.
 */
const CLOSER_LOOKS = [1.5, 2];
/**
 * While it follows a board outside the middle, it looks so often whether there is another one in the middle: somebody can
 * have been in front of that one.
 */
const MIDDLE_AGAIN_MS = 2000;
/**
 * So long a board that is clearly somewhere else counts as no board at all: somebody is in front of ours for a moment, to
 * take the darts out. After that people have to say which one it is.
 */
const ELSEWHERE_AFTER_MS = 10_000;
/** Meanwhile it looks this often where ours was. Also where the one was that it followed before this one. */
const HOME_AGAIN_MS = 2000;

/** One detect() call. */
interface Pass {
  stopped: () => boolean;
  done: Promise<void>;
}

export class Detector {
  /** What runs the model now: "webgpu" or "wasm". */
  backend: string;
  private lastCrop: Crop | null = null;
  /** The size of the last picture: `lastCrop` is in its pixels. */
  private lastFrame = { width: 0, height: 0 };
  private nextLook = 0;
  /** Where the board was last, in a picture of this size, and when. */
  private known: BoardPlace | null = null;
  /**
   * The board that it followed before it lost that one and found this one. Somebody can be in front of ours, so when there
   * is a board in that place again it goes back. During a game only while it still sees this one: otherwise somebody can be
   * in front of this one, and that is ours.
   */
  private previous: BoardPlace | null = null;
  /** Since when it follows this board. */
  private since = 0;
  /** Where our board of this game is, or that of the last one. It moves along while that board stays in view. */
  private mine: BoardPlace | null = null;
  /** The last picture was for a game: BoardChoice wasn't "any". */
  private playing = false;
  /** It follows a board that is clearly somewhere else than ours was. */
  private away = false;
  private homeAt = 0;
  /** It found the board that it follows outside the middle. */
  private aside = false;
  private middleAt = 0;
  /** The last detect() that isn't done. */
  private last: Pass | null = null;
  /** How often it went on in another ONNX Runtime. */
  private restarts = 0;
  /** The frame that is looked at, when it could change in the meantime. */
  private kept: OffscreenCanvas | HTMLCanvasElement | null = null;
  private canvas: OffscreenCanvas | HTMLCanvasElement;
  private ctx: Context2D;
  private input: Float32Array;
  private run: RunModel;
  private session: OrtNs.InferenceSession;
  private size: number;
  private dartThreshold: number;
  private calThreshold: number;
  private maxDarts: number;
  private trackBoard: boolean;
  private keepAtMost = Infinity;
  /** Of the detect() that runs now. */
  private there: LookThere | null = null;
  /** Of the detect() that runs now, or of the last one. */
  private times: LookTimes = { copy: 0, picture: 0, network: 0, points: 0 };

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
    this.run = saysSo(runOf(ort, session, size));
    this.session = session;
    this.size = size;
    this.dartThreshold = dartThreshold;
    this.calThreshold = calThreshold;
    this.maxDarts = maxDarts;
    this.backend = backend;
    this.canvas = newCanvas(size, size);
    const ctx: Context2D | null = this.canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("2D canvas not available");
    this.ctx = ctx;
    this.input = new Float32Array(3 * size * size);
  }

  static async create(o: DetectorOptions): Promise<Detector> {
    const { session, backend, size } = await open(o);
    const detector = new Detector(
      o.ort,
      session,
      backend,
      size,
      o.dartThreshold ?? 0.3,
      o.calibrationThreshold ?? 0.2,
      o.maxDarts ?? 3,
      o.trackBoard ?? false,
    );
    detector.keepAtMost = o.keepAtMost ?? Infinity;
    return detector;
  }

  /**
   * Goes on in another ONNX Runtime, because this one is broken. It still knows where the board is. A detect() that never
   * ended isn't waited for any more, and nothing comes from it.
   */
  async restart(o: Pick<DetectorOptions, "model" | "ort" | "executionProviders">): Promise<void> {
    const { session, backend } = await open({ ...o, inputSize: this.size });
    this.run = saysSo(runOf(o.ort, session, this.size));
    this.session = session;
    this.backend = backend;
    this.restarts++;
    this.last = null;
  }

  /**
   * What the last result is about: exactly the frame of the video that the model looked at. Only until the next
   * detect() or release(). Null for a frame that can't change, which the caller still has itself.
   */
  get lookedAt(): OffscreenCanvas | HTMLCanvasElement | null {
    return this.kept;
  }

  /** Forget the tracked crop (only used with trackBoard), e.g. after the phone was moved. */
  resetCrop(): void {
    this.lastCrop = this.known = this.previous = this.mine = null;
    this.aside = this.away = false;
  }

  /** A person says that the last result is about our board: somebody moved the phone. */
  takeThisBoard(): void {
    if (this.known && this.lastCrop) this.known = { ...this.known, crop: this.lastCrop, at: performance.now() };
    this.previous = null;
    this.aside = this.away = false;
  }

  /**
   * Detect the board and darts in a frame.
   *
   * With an explicit crop, the model sees exactly that square. Otherwise it first looks
   * at the centred square of the frame (or the tracked crop, with trackBoard). If the
   * centred square shows no board, it looks again: closer by, at the whole picture and
   * at both ends of it, or with trackBoard at one of them per frame, in turn. With
   * trackBoard also where the board was last (see BoardChoice). If the board it
   * finds is off-centre or not at the scale the model was trained on, it runs one more
   * pass on a square fitted to the board, and only that result counts.
   *
   * All looks are at the same picture, also of a playing video, and the page gets a turn between them. Calls wait for
   * each other, also for one that was stopped, so the model doesn't run twice at once. When one never ends, only
   * restart() helps.
   */
  detect(frame: Frame, opts: DetectOptions = {}): Promise<DetectionResult> {
    return this.inTurn(opts, async (stopped) => {
      const t0 = performance.now();
      const picture = this.keep(frame);
      this.times = { copy: performance.now() - t0, picture: 0, network: 0, points: 0 };
      this.there = opts.there ?? null;
      try {
        const result = await this.detectNow(picture, { ...opts, stopped });
        // A copy: a check of the 20 after this one adds its looks too.
        return { ...result, times: { ...this.times } };
      } finally {
        this.there = null;
      }
    });
  }

  /**
   * What the model finds in exactly this square, for a Detector on a phone that has it looked at here (see LookThere). After
   * that nothing of the picture is left in here.
   */
  find(frame: Frame, crop: Crop): Promise<Found> {
    return this.inTurn({}, async (stopped) => {
      try {
        return await this.points(frame, crop, stopped);
      } finally {
        this.release();
      }
    });
  }

  /**
   * Whether a second model takes the same number for the 20 in the picture of the last result: see secondOpinion(). `run`
   * is that model. Without it only a board that hangs too slanted can be judged. For a video, or another frame that can
   * change, directly after its detect(); give any other frame along. `busy` is called after each look. `crop`: look at
   * exactly this square. `beside`: other calls get their turn between its looks, and it has a copy of the picture.
   */
  checkTwenty(
    result: DetectionResult,
    run: RunModel | null,
    o: { frame?: Frame; crop?: Crop; stopped?: () => boolean; busy?: () => void; beside?: boolean } = {},
  ): Promise<TwentyCheck> {
    const { busy } = o;
    if (o.beside) return this.checkBeside(result, run, o);
    return this.inTurn(o, async (stopped) => {
      const picture = this.kept ?? o.frame;
      const slant = result.boardFound ? slantOf(result.calibration) : null;
      if (!picture || slant === null) throw new Error("no board to check");
      const { width, height } = frameSize(picture);
      const crop = o.crop ?? nextCrop(result.calibration, width, height);
      return secondOpinion(slant, async (turn) => {
        if (!run) throw new Error("no second model");
        await pause(stopped);
        const { calibration } = await this.runOnce(picture, crop, stopped, turn, run);
        busy?.();
        return this.turnedLook(calibration);
      });
    });
  }

  private async checkBeside(
    result: DetectionResult,
    run: RunModel | null,
    o: { stopped?: () => boolean; crop?: Crop; frame?: Frame },
  ): Promise<TwentyCheck> {
    const picture = this.kept ?? o.frame;
    const slant = result.boardFound ? slantOf(result.calibration) : null;
    if (!picture || slant === null || !run) throw new Error("no board to check, or no second model");
    const { width, height } = frameSize(picture);
    const crop = o.crop ?? nextCrop(result.calibration, width, height);
    // Only what the looks need of it, also with the corners of a turned square.
    const side = Math.min(Math.ceil(1.5 * crop.size), 2 * this.size);
    const copy = newCanvas(side, side);
    const context: Context2D | null = copy.getContext("2d");
    if (!context) throw new Error("2D canvas not available");
    const from = { x: crop.x - crop.size / 4, y: crop.y - crop.size / 4, size: 1.5 * crop.size };
    context.fillStyle = "#000";
    context.fillRect(0, 0, side, side);
    context.drawImage(picture, from.x, from.y, from.size, from.size, 0, 0, side, side);
    const inCopy = { x: side / 6, y: side / 6, size: side / 1.5 };
    try {
      return await secondOpinion(slant, (turn) =>
        this.inTurn(o, async (stopped) => {
          await pause(stopped);
          const { calibration } = await this.runOnce(copy, inCopy, stopped, turn, run);
          return this.turnedLook(calibration);
        }),
      );
    } finally {
      copy.width = copy.height = 0;
    }
  }

  /** Also when they can't be a real board, as with the picture upside down: the rules were measured that way. */
  private turnedLook(calibration: CalibrationPoint[]) {
    const isFound = calibration.every((p) => p.confidence >= this.calThreshold);
    const found = isFound ? slantOf(calibration) : null;
    return found === null ? null : { slant: found, sure: calibration.reduce((sum, p) => sum + p.confidence / 4, 0) };
  }

  /** One at a time. */
  private async inTurn<T>(
    opts: Pick<DetectOptions, "stopped">,
    work: (stopped: () => boolean) => Promise<T>,
  ): Promise<T> {
    const [before, { restarts }] = [this.last, this];
    let finish!: () => void;
    const done = new Promise<void>((resolve) => (finish = resolve));
    const stopped = () => restarts !== this.restarts || (opts.stopped?.() ?? false);
    const pass: Pass = { stopped, done };
    this.last = pass;
    try {
      if (before) await before.done;
      stopIf(stopped);
      return await work(stopped);
    } finally {
      // Not when a newer one is using the canvas already.
      if (this.last === pass) {
        this.last = null;
        if (pass.stopped()) this.release();
      }
      finish();
    }
  }

  /** Let go of the last picture, for when the camera stops. */
  release(): void {
    if (this.kept) this.kept.width = this.kept.height = 0;
    this.kept = null;
    this.ctx.clearRect(0, 0, this.size, this.size);
    this.input.fill(0);
  }

  private async detectNow(frame: Frame, { crop, stopped, board = "any" }: DetectOptions): Promise<DetectionResult> {
    const t0 = performance.now();
    if (crop) {
      const r = await this.runOnce(frame, crop, stopped);
      return { ...r, totalMs: performance.now() - t0 };
    }
    const { width, height } = frameSize(frame);
    const square = centreSquare(width, height);
    // The phone was turned, or its camera gives another size.
    if (width !== this.lastFrame.width || height !== this.lastFrame.height) this.lastCrop = null;
    this.lastFrame = { width, height };
    const tracked = this.trackBoard ? this.lastCrop : null;
    if (board !== "any" && !this.playing && this.mine) {
      // The board of the last game is still ours. When it follows another one by now, people have to say whose that is.
      this.known = this.mine;
      this.previous = null;
      this.away = true;
    }
    this.playing = board !== "any";
    const known = this.knownIn(width, height);
    if (board === "ours" || !this.previous || !isIn(this.previous, width, height)) this.previous = null;
    const { previous } = this;
    const ours = board === "sure" || board === "ours" ? known : null;
    if (!ours) this.away = false;
    const isAt = (x: DetectionResult, place: BoardPlace) =>
      x.boardFound && !isOther(nextCrop(x.calibration, width, height), place.crop);
    const isElsewhere = (x: DetectionResult) => ours !== null && x.boardFound && !isAt(x, ours);
    let elsewhere: DetectionResult | null = null;
    /** Not another board, unless it follows that one already. */
    const only = (x: DetectionResult): DetectionResult => {
      if (this.away || !isElsewhere(x)) return x;
      elsewhere ??= x;
      return { ...x, boardFound: false, darts: [], others: [] };
    };
    let r = only(await this.look(frame, tracked ?? square, stopped));
    let inferenceMs = r.inferenceMs;
    if (!tracked && r.boardFound) this.aside = false;
    for (const { crop, aside } of tracked ? [] : this.otherPlaces(width, height, board)) {
      if (r.boardFound) break;
      await pause(stopped);
      r = only(await this.look(frame, crop, stopped));
      inferenceMs += r.inferenceMs;
      if (r.boardFound) this.aside = aside;
      else this.nextLook++;
    }
    let other = false;
    const aimedHere = previous !== null && tracked !== null && isNearer(tracked, previous.crop, width, height);
    const old = this.away ? ours : aimedHere ? null : previous;
    if (
      tracked &&
      r.boardFound &&
      this.aside &&
      !this.away &&
      board !== "ours" &&
      t0 - this.middleAt >= MIDDLE_AGAIN_MS
    ) {
      this.middleAt = t0;
      await pause(stopped);
      const middle = await this.look(frame, square, stopped);
      inferenceMs += middle.inferenceMs;
      if (middle.boardFound) {
        const there = nextCrop(middle.calibration, width, height);
        other = isOther(there, tracked) && (board !== "sure" || isNearer(there, tracked, width, height));
      }
      if (other) {
        r = middle;
        this.aside = false;
        this.previous = null;
      }
    } else if (tracked && r.boardFound && old && !isAt(r, old) && t0 - this.homeAt >= HOME_AGAIN_MS) {
      this.homeAt = t0;
      await pause(stopped);
      const home = await this.look(frame, old.crop, stopped);
      inferenceMs += home.inferenceMs;
      if (isAt(home, old)) r = home;
    }
    this.away &&= isElsewhere(r);
    if (elsewhere && !r.boardFound && !tracked && ours && t0 - ours.at >= ELSEWHERE_AFTER_MS) {
      r = elsewhere;
      [this.away, this.homeAt] = [true, t0];
    }
    if (this.trackBoard) {
      this.lastCrop = r.boardFound ? nextCrop(r.calibration, width, height) : null;
      if (this.lastCrop && !this.away) {
        const place = { crop: this.lastCrop, width, height, at: t0 };
        if (known && !other && isOther(place.crop, known.crop)) other = this.changes(known, place);
        // They aimed at this one. Not at once: it can be half a board behind somebody's arm.
        const aimed = this.previous !== null && isNearer(place.crop, this.previous.crop, width, height);
        if (aimed && t0 - this.since >= HOME_AGAIN_MS) this.previous = null;
        this.known = place;
        if (ours || (this.mine && !isOther(place.crop, this.mine.crop))) this.mine = place;
      }
      // First where it was.
      else if (tracked) this.nextLook = 0;
    }
    if (this.away && ours && t0 - ours.at < ELSEWHERE_AFTER_MS)
      return { ...r, boardFound: false, darts: [], others: [], inferenceMs, totalMs: performance.now() - t0 };
    const said = { ...(other && { other }), ...(this.away && { elsewhere: true }) };
    return { ...r, ...said, inferenceMs, totalMs: performance.now() - t0 };
  }

  private knownIn(width: number, height: number) {
    return this.known && isIn(this.known, width, height) ? this.known : null;
  }

  /** The board is suddenly somewhere else. Returns whether that is because it went back to the one before. */
  private changes(from: BoardPlace, to: BoardPlace): boolean {
    const back = this.previous !== null && !isOther(to.crop, this.previous.crop);
    if (back) {
      this.previous = null;
      this.aside = false;
    } else if (!this.previous || from.at - this.since >= ELSEWHERE_AFTER_MS) {
      // Not when it followed that one only for a moment, such as half a board behind somebody's arm.
      this.previous = from;
    }
    this.since = to.at;
    return back;
  }

  /** Where to look when the middle shows no board: one of these places, or without trackBoard all of them. */
  private otherPlaces(width: number, height: number, board: BoardChoice): { crop: Crop; aside: boolean }[] {
    const square = centreSquare(width, height);
    const closer = CLOSER_LOOKS.map((zoom) => ({ crop: enlarged(square, zoom), aside: false }));
    const further = outsideMiddle(width, height).map((crop) => ({ crop, aside: true }));
    if (!this.trackBoard) return [...closer, ...further];
    const known = this.knownIn(width, height);
    const before = this.previous ? [{ crop: this.previous.crop, aside: false }] : [];
    const places = [...before, ...closer, ...(known && board !== "any" ? [] : further)];
    // Every other time where it was: mostly it is back there.
    const inTurn = known ? places.flatMap((place) => [{ crop: known.crop, aside: this.aside }, place]) : places;
    return [inTurn[this.nextLook % inTurn.length]!];
  }

  /** The frame itself, or a copy when its picture can change while the model runs. */
  private keep(frame: Frame): Frame {
    const size = frameSize(frame);
    if (!canChange(frame) || !size.width || !size.height) return frame;
    const scale = Math.min(1, this.keepAtMost / Math.min(size.width, size.height));
    const [width, height] = [Math.round(size.width * scale), Math.round(size.height * scale)];
    this.kept ??= newCanvas(width, height);
    if (this.kept.width !== width || this.kept.height !== height) Object.assign(this.kept, { width, height });
    const context: Context2D | null = this.kept.getContext("2d");
    if (!context) return frame;
    context.drawImage(frame, 0, 0, width, height);
    return this.kept;
  }

  /**
   * Look at a square of the frame. A board that doesn't fit it well is looked at again in a square of its own, and
   * that look decides: a board that isn't there from closer up was a mistake.
   */
  private async look(frame: Frame, crop: Crop, stopped: DetectOptions["stopped"]): Promise<DetectionResult> {
    const first = await this.runOnce(frame, crop, stopped);
    if (!first.boardFound) return first;
    const fitted = nextCrop(first.calibration, first.frame.width, first.frame.height);
    if (cropsClose(crop, fitted)) return first;
    await pause(stopped);
    const second = await this.runOnce(frame, fitted, stopped);
    return { ...second, inferenceMs: first.inferenceMs + second.inferenceMs };
  }

  /** `turn`: turned by so many degrees clockwise around its middle. The points are then those of the turned picture. */
  private async runOnce(
    frame: Frame,
    crop: Crop,
    stopped: DetectOptions["stopped"],
    turn = 0,
    run: RunModel = this.run,
  ): Promise<DetectionResult> {
    let t0 = performance.now();
    const result = (found: Found, inferenceMs: number) => ({
      ...resultOf(found, this.dartThreshold, this.calThreshold, this.maxDarts),
      ...{ backend: this.backend, crop, frame: frameSize(frame), inferenceMs },
      totalMs: performance.now() - t0,
    });
    if (this.there) {
      const found = await this.there(frame, crop);
      stopIf(stopped);
      const ms = performance.now() - t0;
      this.times.network += ms;
      if (found) return { ...result(found, ms), far: found.far };
      t0 = performance.now();
    }
    const before = this.times.network;
    const found = await this.points(frame, crop, stopped, turn, run);
    return result(found, this.times.network - before);
  }

  private async points(
    frame: Frame,
    crop: Crop,
    stopped: DetectOptions["stopped"],
    turn = 0,
    run: RunModel = this.run,
  ): Promise<Found> {
    const t0 = performance.now();
    const s = this.size;
    this.ctx.fillStyle = "#000";
    this.ctx.fillRect(0, 0, s, s);
    if (turn === 0) this.ctx.drawImage(frame, crop.x, crop.y, crop.size, crop.size, 0, 0, s, s);
    else this.drawTurned(frame, crop, turn);
    const px = this.ctx.getImageData(0, 0, s, s).data;
    const plane = s * s;
    for (let i = 0, j = 0; i < plane; i++, j += 4) {
      this.input[i] = px[j]! / 255;
      this.input[i + plane] = px[j + 1]! / 255;
      this.input[i + 2 * plane] = px[j + 2]! / 255;
    }
    const t1 = performance.now();
    const { peaks, offsets } = await run(this.input);
    stopIf(stopped);
    const inferenceMs = performance.now() - t1;
    const weakest = Math.min(WEAKEST, this.dartThreshold);
    const found = foundIn(peaks, offsets, s / STRIDE, crop.size / s, crop, weakest, this.maxDarts + MAX_OTHERS);
    this.times.picture += t1 - t0;
    this.times.network += inferenceMs;
    this.times.points += performance.now() - t1 - inferenceMs;
    return found;
  }

  /** With what is around the square in its corners. */
  private drawTurned(frame: Frame, crop: Crop, turn: number): void {
    const { width, height } = frameSize(frame);
    const scale = this.size / crop.size;
    const [x, y] = [-(crop.x + crop.size / 2) * scale, -(crop.y + crop.size / 2) * scale];
    this.ctx.save();
    this.ctx.translate(this.size / 2, this.size / 2);
    this.ctx.rotate((turn * Math.PI) / 180);
    this.ctx.drawImage(frame, x, y, width * scale, height * scale);
    this.ctx.restore();
  }

  async dispose(): Promise<void> {
    await this.session.release();
  }
}

/** Starts the model with the first of the providers that can really run it. */
async function open(o: Pick<DetectorOptions, "model" | "ort" | "executionProviders" | "inputSize" | "warmup">) {
  const eps = o.executionProviders ?? ["webgpu", "wasm"];
  const size = o.inputSize ?? 640;
  const model = typeof o.model === "string" ? await fetchModel(o.model) : new Uint8Array(o.model);
  let lastErr: unknown;
  for (const ep of eps) {
    if (ep === "webgpu" && !(globalThis.navigator as Navigator & { gpu?: unknown })?.gpu) continue;
    try {
      const session = await startIn(o.ort, model, ep);
      if (o.warmup ?? true) {
        // The first run compiles GPU shaders (seconds on WebGPU); do it now, and fall
        // back to the next provider if this one cannot actually run the model.
        const zeros = new o.ort.Tensor("float32", new Float32Array(3 * size * size), [1, 3, size, size]);
        await alone(o.ort, () => session.run({ image: zeros }), false);
      }
      return { session, backend: ep, size };
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`no execution provider worked (${eps.join(", ")}): ${String(lastErr)}`);
}

async function fetchModel(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`could not load the model from ${url}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

function newCanvas(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
  return typeof OffscreenCanvas !== "undefined"
    ? new OffscreenCanvas(width, height)
    : Object.assign(document.createElement("canvas"), { width, height });
}

function stopIf(stopped: DetectOptions["stopped"]): void {
  if (stopped?.()) throw new Error("stopped");
}

/**
 * Lets the page handle taps and draw before the next run of the model, which can take a second on a slow phone. Only a
 * new task does that: waiting for a promise that is already done doesn't.
 */
async function pause(stopped: DetectOptions["stopped"]): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve));
  stopIf(stopped);
}

function canChange(f: Frame): boolean {
  return [
    typeof HTMLVideoElement !== "undefined" && f instanceof HTMLVideoElement,
    typeof HTMLCanvasElement !== "undefined" && f instanceof HTMLCanvasElement,
    typeof OffscreenCanvas !== "undefined" && f instanceof OffscreenCanvas,
  ].some(Boolean);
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

/** Boards beside each other are at least as far apart as they are wide. The same one is measured almost in one place. */
function isOther(a: Crop, b: Crop): boolean {
  const apart = Math.hypot(a.x + a.size / 2 - (b.x + b.size / 2), a.y + a.size / 2 - (b.y + b.size / 2));
  return apart > 0.4 * Math.max(a.size, b.size);
}

/** At least twice as near to the middle of the picture: people aim at their own board. */
function isNearer(a: Crop, b: Crop, w: number, h: number): boolean {
  const from = (c: Crop) => Math.hypot(c.x + (c.size - w) / 2, c.y + (c.size - h) / 2);
  return from(a) < from(b) / 2;
}

const isIn = (place: BoardPlace, w: number, h: number) => place.width === w && place.height === h;

export function centreSquare(w: number, h: number): Crop {
  const size = Math.min(w, h);
  return { x: (w - size) / 2, y: (h - size) / 2, size };
}

/**
 * The whole picture as one square, for a large board that sticks out of the middle, and the squares at both ends, for a
 * smaller one. Nothing in a picture that is almost square itself.
 */
function outsideMiddle(w: number, h: number): Crop[] {
  const [size, long] = [Math.min(w, h), Math.max(w, h)];
  if (long < 1.1 * size) return [];
  return [
    { x: (w - long) / 2, y: (h - long) / 2, size: long },
    { x: 0, y: 0, size },
    { x: w - size, y: h - size, size },
  ];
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

/** The points in raw model outputs (peaks: 5 x g x g, offsets: 2 x g x g), in frame pixels. At most so many tips. */
function foundIn(
  peaks: Float32Array,
  offsets: Float32Array,
  g: number,
  scale: number,
  crop: Crop,
  weakest: number,
  most: number,
): Found {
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
  const cand: [number, number][] = [];
  for (let i = 0, o = 4 * plane; i < plane; i++) {
    const v = peaks[o + i]!;
    if (v >= weakest) cand.push([v, i]);
  }
  cand.sort((a, b) => b[0] - a[0]);
  return { calibration, tips: cand.slice(0, most).map(([confidence, i]) => ({ ...toFrame(i), confidence })) };
}

type Seen = Pick<DetectionResult, "calibration" | "boardFound" | "darts" | "others">;
/** What those points are on the board. */
function resultOf({ calibration, tips }: Found, dartThreshold: number, calThreshold: number, maxDarts: number): Seen {
  const isThere = calibration.every((p) => p.confidence >= calThreshold) && isBoard(calibration);
  const h = isThere ? homography(calibration, CALIBRATION_MM) : null;
  const darts: Dart[] = [];
  const others: Dart[] = [];
  for (const { confidence, ...p } of h ? tips : []) {
    const counts = confidence >= dartThreshold && darts.length < maxDarts;
    if (!counts && others.length >= MAX_OTHERS) break;
    const b = applyHomography(h!, p);
    const segment = segmentAt(b.x, b.y);
    (counts ? darts : others).push({
      ...{ ...p, boardX: b.x, boardY: b.y, segment, score: segmentValue(segment), confidence },
    });
  }
  return { calibration, boardFound: h !== null, darts, others };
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
): Seen {
  const weakest = Math.min(WEAKEST, dartThreshold);
  const found = foundIn(peaks, offsets, g, scale, crop, weakest, maxDarts + MAX_OTHERS);
  return resultOf(found, dartThreshold, calThreshold, maxDarts);
}
