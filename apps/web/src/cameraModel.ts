import {
  type BoardChoice,
  type DetectionResult,
  type LookThere,
  Detector as ModelDetector,
  isBroken,
  isTooSlanted,
  runOf,
  slantOf,
  startIn,
  SteadyPlace,
} from "@knurl/detector-onnx";
import {
  fromFrameDetector,
  type DetectedDart,
  type Detector,
  type LeftOut,
  type PhonePlace,
} from "@knurl/protocol/detector";
import { ChipNow, type Wait } from "./computerTest/chipWait";
import { looksEmpty } from "./emptyFirst";
import { reportError } from "./errors";
import { type Backend, CHECK_URL, type CheckModel, ExtraCheck } from "./extraCheck";
import { type Broke, Looks, MOST_ANEW } from "./looks";
import { doubtModel, keepOnly, modelBefore, modelFile } from "./modelFiles";
import { newVersionFirst } from "./newVersion";
import { canLoad, currentRuns, loadRuntime, missesCard, NoFile, type Runs, settleBuild, startAny } from "./onnxRuntime";
import { lastPageKnown } from "./openNote";
import { Twenty } from "./twenty";
import { TRIAL } from "./trialModel";
import { currentModel, goOnWith, type Model, trialFailed, USUAL } from "./whichModel";

/** Where a self-hoster puts the model file (see docs/self-hosting.md); the name is versioned. */
export const MODEL_URL = USUAL.url;
/** The ONNX Runtime that this page uses now. */
let runtime: Awaited<ReturnType<typeof loadRuntime>> | null = null;
const broke: Broke = { times: 0, loading: null };
const ONLY_PROCESSOR = { executionProviders: ["wasm"] };
/** What may run the model: not a graphics card that failed twice, or in a build without one. */
const runsOn = (onlyProcessor: boolean) => (onlyProcessor || currentRuns().build === "plain" ? ONLY_PROCESSOR : {});
/** Only once for each page. */
let knowsVersion: Promise<void> | null = null;

/** One frame without darts can be a miss. */
const EMPTY_FRAMES = 3;
/** More than a visit has: print on the board can look like a dart, and must not take the place of a real one. */
const MAX_TIPS = 10;

/**
 * Model files of other versions, which a phone can still have in its browser's cache. The newest is in it too: for when
 * model.json names the one before it again.
 */
const OLD_MODELS = ["0.1.0", "0.2.0", "0.3.0", "0.4.0", "0.5.0"]
  .map((version) => `knurl-darts-${version}.onnx`)
  .filter((file) => file !== USUAL.file);

/**
 * Frees the 12.5 MB that an earlier model takes on this phone. A page can't delete from the browser's cache, but it can
 * ask for the file again: the server no longer has it, and that answer takes its place. Asks first whether the server
 * has it, because then it would only be downloaded again. (Not with `only-if-cached`: not every browser keeps to it.)
 */
export async function dropOldModels(): Promise<void> {
  for (const file of OLD_MODELS) {
    const url = `/models/${file}`;
    try {
      const there = await fetch(url, { method: "HEAD", cache: "no-store" });
      // To its end: Chromium doesn't look for a new version of Knurl while an answer is still open.
      if (there.status === 404) await (await fetch(url, { cache: "reload" })).arrayBuffer();
    } catch {
      // No connection: the next time will do.
    }
  }
}

/** The source id on throws from the camera model. */
export const MODEL_SOURCE = "knurl-onnx";

/** Whether the camera can count: also without the file on the server, on a phone that has the model before it. */
export async function modelInstalled(): Promise<boolean | "unknown"> {
  const there = await onServer();
  return there === true || (await modelBefore(USUAL.url)) !== null || there;
}
/**
 * Whether this server has the model file, or "unknown" when it gives no answer to that. The app shell answers unknown
 * paths in some setups, so an HTML answer means no.
 */
async function onServer(): Promise<boolean | "unknown"> {
  try {
    const res = await fetch(MODEL_URL, { method: "HEAD", cache: "no-store" });
    // Something in front of the server, such as a proxy during an update.
    if (res.status >= 500) return "unknown";
    return res.ok && !(res.headers.get("content-type") ?? "").includes("text/html");
  } catch {
    return "unknown";
  }
}

/** To the server's log, because otherwise only the person with the phone knows. With the step, and what ran the model. */
function reportModelError(step: string, on: string, e: unknown): void {
  const error = new Error(`Camera model: ${step} failed (${on}): ${e instanceof Error ? e.message : String(e)}`);
  if (e instanceof Error && e.stack) error.stack = e.stack;
  reportError(error);
}

/** Apart from loadCheck: what it returns would otherwise hold on to the 12.5 MB of the file for as long as it is there. */
async function startCheck(ort: NonNullable<typeof runtime>, model: Uint8Array, on: Backend): Promise<CheckModel> {
  const session = await startIn(ort, model, on);
  // There is nothing to give back to one that is broken.
  const release = () => (ort === runtime ? session.release() : Promise.resolve());
  return { on, run: runOf(ort, session), release };
}

/** In the ONNX Runtime that the first model runs in: see docs/decisions/0009-second-model-for-the-20.md for why. */
async function loadCheck(first: Backend): Promise<CheckModel> {
  const model = new Uint8Array(await modelFile(CHECK_URL));
  const ort = runtime!;
  try {
    if (first === "wasm") return await startCheck(ort, model, "wasm");
    return await startCheck(ort, model, "webgpu").catch(() => startCheck(ort, model, "wasm"));
  } catch (e) {
    // A look of the first model broke it meanwhile. That isn't a failure of this one: it is asked for again in the new one.
    if (isBroken(ort)) while (ort === runtime) await new Promise((r) => setTimeout(r, 100));
    else await doubtModel(CHECK_URL);
    throw e;
  }
}

/** The second model that checks the 20. */
export const extraCheck = (): ExtraCheck =>
  new ExtraCheck(
    loadCheck,
    (e) => reportModelError("the extra check of the 20", "gpu" in navigator ? "has WebGPU" : "no WebGPU", e),
    () => currentRuns().build,
  );

/** In how many places a board can be in a photo. */
const PLACES = 6;

export interface CameraModelDetector extends Detector<HTMLVideoElement> {
  visitOver: (early?: boolean, landing?: boolean) => void;
  visitBack: () => void;
  noDart: (dart: DetectedDart) => void;
  /** A person changed something in the turn that is on now. */
  touched: () => void;
  /** A new game began: what is in the board is from before it. */
  newGame: () => void;
  roomFor: (darts: number) => void;
  /** When the model last looked at a frame (Date.now()), 0 before the first. */
  lastFrameAt: () => number;
  /** How often it has looked. */
  looks: () => number;
  /** What it does now, or would do if it was started. */
  doing: () => "runtime" | "model" | "looking";
  /** Which build of ONNX Runtime runs it, and how late the browser hears from the graphics chip. */
  runs: () => Runs & { chip?: Wait["is"] };
  /** Everything was loaded anew, because it didn't work any more: see Looks. */
  wasLoadedAnew: () => boolean;
  /** What the model sees in one picture that isn't of the camera. Not while that runs. */
  lookAt: (picture: HTMLCanvasElement) => Promise<DetectionResult>;
}

/**
 * Compares 64 x 64 points, spread over the square the model starts from, with those of the picture before. Single
 * pixels, so the noise that every live camera has isn't averaged away: only a frozen picture is exactly the same.
 */
function pictureCheck(): (video: HTMLVideoElement) => boolean {
  const SIDE = 64;
  let context: CanvasRenderingContext2D | null = null;
  let before: Uint8ClampedArray | null = null;
  return (video) => {
    if (!context) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = SIDE;
      context = canvas.getContext("2d", { willReadFrequently: true });
    }
    if (!context) return true;
    const side = Math.min(video.videoWidth, video.videoHeight);
    const [x, y] = [(video.videoWidth - side) / 2, (video.videoHeight - side) / 2];
    context.imageSmoothingEnabled = false;
    context.drawImage(video, x, y, side, side, 0, 0, SIDE, SIDE);
    const now = context.getImageData(0, 0, SIDE, SIDE).data;
    const same = before?.every((value, i) => value === now[i]) ?? false;
    before = now;
    return !same;
  };
}

/**
 * The camera model as a Detector. ONNX Runtime and the model are only downloaded when it first starts,
 * so pages that never use it don't pay for them, and they stay loaded for later starts. `onEmptyBoard` is called
 * when it sees the board without darts for a few frames, `onFrame` with everything it found in each frame of the video,
 * and that frame itself, for as long as the call lasts and until the events that follow from it. `counts`: false while
 * it isn't sure where the 20 is (see Twenty). `phone`: where the phone is, null when that isn't known. Absent for a look
 * that says nothing about it. `onPicture` is called when the picture is taken that it looks at: the game
 * can go on before the answer comes. `board`: which board it may take (see whichBoard.ts). `extra`: checks the 20. Without
 * it only a person can say that it is right. `between`: no turn is going on, so people can be asked something.
 * `onLeftOut`: see fromFrameDetector. `keepAtMost`: see the detector's options. `there`:
 * who looks at the next picture instead of this phone. `isEmpty`: the last few looks saw an empty board.
 */
export function cameraModelDetector(
  onEmptyBoard: () => void,
  onFrame: (
    result: DetectionResult,
    video: HTMLVideoElement,
    frame: CanvasImageSource | null,
    counts: boolean,
    phone?: PhonePlace | null,
  ) => void,
  onPicture: () => void,
  twenty: Twenty = new Twenty(),
  board: () => BoardChoice = () => "any",
  extra: ExtraCheck | null = null,
  between: () => boolean = () => true,
  onLeftOut: (change: LeftOut) => void = () => undefined,
  keepAtMost?: number,
  there: (isEmpty: boolean) => LookThere | undefined = () => undefined,
): CameraModelDetector {
  // Set in the page before it loads. No address or setting does that. A stand-in model sees the same in every picture.
  const { knurlSameTwenty } = globalThis as { knurlSameTwenty?: () => boolean };
  let emptyFrames = 0;
  let lastFrame = 0;
  let looked = 0;
  let loading: Promise<Detector<HTMLVideoElement>> | null = null;
  let inner: Detector<HTMLVideoElement> | null = null;
  let model: ModelDetector | null = null;
  let step = "";
  let isAnew = false;
  const chip = new ChipNow();
  let most: number | null = null;
  const steady = new SteadyPlace();
  /** Whether the look counts now. It never does without an answer. */
  const checkTwenty = async (
    by: ModelDetector,
    r: DetectionResult,
    stopped: (() => boolean) | undefined,
    busy: (() => void) | undefined,
  ): Promise<boolean> => {
    const slant = slantOf(r.calibration)!;
    if (knurlSameTwenty)
      return twenty.checked({ slant, turned: [], sure: [], agrees: knurlSameTwenty() }, performance.now());
    if (!isTooSlanted(slant) && !extra?.ready) {
      extra?.prepare(by.backend as Backend);
      return twenty.unchecked(performance.now(), extra ? extra.current() : "none");
    }
    const from = performance.now();
    const loaded = extra?.loaded;
    try {
      const check = await chip.during(() =>
        by.checkTwenty(r, extra?.run ?? null, { ...(stopped && { stopped }), ...(busy && { busy }) }),
      );
      const looked = check.turned.length > 0;
      if (looked) extra?.worked();
      const now = performance.now();
      const times = looked && loaded && { ms: Math.round(now - from), on: loaded.on, loadMs: loaded.ms };
      return twenty.checked({ ...check, ...times }, now);
    } catch (e) {
      if (stopped?.()) throw e;
      // When its model failed, that says so itself.
      if (extra?.ready) reportModelError("checking the 20", loaded?.on ?? by.backend, e);
      return twenty.unchecked(performance.now(), extra?.ready ? "failed" : (extra?.current() ?? null));
    }
  };
  let isBeside = false;
  /** Beside the counting, for a phone that sags (see Twenty). When it can't be done now, it is tried again later. */
  const checkBeside = async (
    by: ModelDetector,
    r: DetectionResult,
    stopped: (() => boolean) | undefined,
  ): Promise<void> => {
    const from = performance.now();
    if (isBeside || !extra || !twenty.wantsBeside(from)) return;
    if (!extra.ready) return extra.prepare(by.backend as Backend);
    const { loaded } = extra;
    if (!loaded) return;
    twenty.besideBegins(from);
    isBeside = true;
    try {
      const check = await chip.during(() =>
        by.checkTwenty(r, extra.run, { beside: true, ...(stopped && { stopped }) }),
      );
      extra.worked();
      const times = { ms: Math.round(performance.now() - from), on: loaded.on, loadMs: loaded.ms };
      twenty.checkedBeside({ ...check, ...(check.turned.length > 0 && times) });
    } catch {
      // The camera stopped, or its model failed, which says so itself.
    } finally {
      isBeside = false;
      extra.close();
    }
  };
  const startModel = async (file: ArrayBuffer, isOver: boolean): Promise<ModelDetector> => {
    step = "loading ONNX Runtime";
    const ort = (runtime = await loadRuntime(isOver));
    step = "starting the model";
    const onlyProcessor = broke.times > 1;
    // A phone on a stand doesn't move: start each frame from the board found in the one before.
    const started = await ModelDetector.create({
      model: file,
      ort,
      trackBoard: true,
      maxDarts: MAX_TIPS,
      ...(keepAtMost !== undefined && { keepAtMost }),
      ...runsOn(onlyProcessor),
    });
    // Then it did start, but not on what this build is for.
    if (await missesCard(started.backend, onlyProcessor)) {
      await started.dispose().catch(() => undefined);
      throw new Error("the graphics card doesn't work in it");
    }
    return started;
  };
  /** Apart from `load`: what that returns would otherwise hold on to the 12.5 MB of the file. */
  const startWhatWorks = async (isOver: boolean): Promise<ModelDetector> => {
    if (!TRIAL || currentModel() !== TRIAL) return startUsual(isOver);
    try {
      return await startThis(TRIAL, isOver);
    } catch (e) {
      const isThere = step !== "loading the model";
      // Without all of ONNX Runtime the usual one can't start either, and it says nothing about this one.
      if (step === "loading ONNX Runtime" || (isThere && !(await canLoad()))) throw e;
      reportModelError(`${step} (${TRIAL.file})`, "gpu" in navigator ? "has WebGPU" : "no WebGPU", e);
      trialFailed(isThere ? "start" : "download");
      return startUsual(runtime !== null && isBroken(runtime));
    }
  };
  /** When it can't be downloaded, a phone that still has the one before it goes on with that. */
  const startUsual = async (isOver: boolean): Promise<ModelDetector> => {
    try {
      const started = await startThis(USUAL, isOver);
      goOnWith(null);
      return started;
    } catch (e) {
      const url = step === "loading the model" ? await modelBefore(USUAL.url) : null;
      if (url === null) throw e;
      reportModelError(`${step} (${USUAL.file})`, "the one before it goes on", e);
      goOnWith({ file: url.split("/").pop()!, url });
      return startThis(currentModel(), isOver);
    }
  };
  const startThis = async ({ url, sha256 }: Model, isOver: boolean): Promise<ModelDetector> => {
    // First, so that a model that can't be downloaded isn't taken for a build that doesn't work.
    step = "loading the model";
    const file = await modelFile(url, sha256);
    return startAny(
      (anew) => startModel(file, anew),
      isOver,
      (build, e) =>
        reportModelError(`${step} in the ${build} build`, "gpu" in navigator ? "has WebGPU" : "no WebGPU", e),
    );
  };
  const load = async () => {
    step = "looking for a new version";
    await Promise.all([(knowsVersion ??= newVersionFirst()), lastPageKnown()]);
    settleBuild();
    await broke.loading;
    // Somebody left this page when it broke, and came back.
    const isOver = runtime !== null && isBroken(runtime) && broke.times < MOST_ANEW;
    if (isOver) broke.times++;
    const loaded = (model = await startWhatWorks(isOver));
    await chip.runsIn(runtime!, loaded.backend);
    void dropOldModels();
    // Only now: until the usual one has started, the one before it can still be needed. The usual one too, so that a phone
    // that tries another one can go back without a download.
    void keepOnly([MODEL_URL, CHECK_URL, currentModel().url]);
    const looks = new Looks(async (why, onlyProcessor) => {
      reportModelError("looking", loaded.backend, `${why.message}. So everything is loaded anew`);
      try {
        const file = await modelFile(currentModel().url, currentModel().sha256).catch((e: unknown) => {
          throw new NoFile(e instanceof Error ? e.message : String(e));
        });
        const other = await loadRuntime(true);
        await loaded.restart({ model: file, ort: other, ...runsOn(onlyProcessor) });
        runtime = other;
        await chip.runsIn(other, loaded.backend);
        isAnew = true;
        extra?.runtimeIsAnew();
      } catch (e) {
        reportModelError("loading it anew", loaded.backend, e);
        throw e;
      }
    }, broke);
    return fromFrameDetector<HTMLVideoElement>({
      id: MODEL_SOURCE,
      label: "Camera model",
      hasNewPicture: pictureCheck(),
      onLeftOut,
      detector: {
        release: () => loaded.release(),
        async detect(video, stopped, busy) {
          // Rejects after a stop, so nothing below hears of an old frame.
          const failed = (e: unknown) => {
            if (!stopped?.()) reportModelError("looking at a frame", loaded.backend, e);
            throw e;
          };
          const r = await looks
            .take(
              () => {
                onPicture();
                const now = { stopped, board: board(), there: there(emptyFrames >= EMPTY_FRAMES) };
                return chip.during(() => loaded.detect(video, now));
              },
              () => stopped?.() ?? false,
            )
            .catch(failed);
          busy?.();
          if (r.other) twenty.otherBoard();
          const isBetween = emptyFrames >= EMPTY_FRAMES && between();
          const says = twenty.look({ ...r, between: isBetween }, performance.now());
          // Somebody said that this is our board: before that it only waits.
          if (r.elsewhere && says !== "waits") loaded.takeThisBoard();
          const counts =
            says === "check" ? await checkTwenty(loaded, r, stopped, busy).catch(failed) : says === "counts";
          // It is only there for the check. One that was loaded for nothing closes by itself: the board can be back in its
          // old place, and leave it again at once.
          if (counts && r.boardFound) {
            if (twenty.wasAsked() || says === "check") extra?.close();
            else void checkBeside(loaded, r, stopped);
          }
          // While it isn't sure of the 20, the points can be on other wires, and then the phone would seem to be elsewhere.
          const isSeen = counts && r.boardFound;
          const goes = isSeen ? twenty.goesOn() : "on";
          const moved = isSeen && twenty.hasMoved();
          if (moved || goes === "again") steady.forget();
          const phone = isSeen ? steady.seen(r.calibration, r.frame, performance.now()) : undefined;
          lastFrame = Date.now();
          looked++;
          onFrame(r, video, loaded.lookedAt, counts, phone);
          if (!counts) return null;
          emptyFrames = looksEmpty(r) ? emptyFrames + 1 : 0;
          if (emptyFrames >= EMPTY_FRAMES) onEmptyBoard();
          const tips = (darts: DetectionResult["darts"]) =>
            darts.map(({ boardX, boardY, segment, confidence }) => ({ boardX, boardY, segment, confidence }));
          const more = {
            ...(goes !== "on" && { after: goes }),
            ...(moved && { moved: true as const }),
            ...(phone && { phone }),
          };
          return { boardFound: r.boardFound, darts: tips(r.darts), others: tips(r.others), ...more };
        },
      },
    });
  };
  return {
    id: MODEL_SOURCE,
    label: "Camera model",
    needsCamera: true,
    async start(ctx) {
      ctx.emit({ type: "status", status: "starting", message: "Loading the camera model" });
      loading ??= load();
      try {
        inner = await loading;
      } catch (e) {
        // Let the next start try again, for example after a network error.
        loading = null;
        // The trial's file was compared with its sum, so that one can't be broken. And one from before can't be downloaded.
        if (step === "starting the model" && currentModel() === USUAL) void doubtModel(MODEL_URL);
        reportModelError(step, "gpu" in navigator ? "has WebGPU" : "no WebGPU", e);
        throw e;
      }
      if (ctx.signal.aborted) return;
      twenty.cameraStarts();
      // Now, so that it is there when the board is.
      if (!knurlSameTwenty && twenty.isUnknown()) extra?.prepare(model!.backend as Backend);
      // Somebody may have moved the phone.
      model?.resetCrop();
      steady.forget();
      if (most !== null) inner.roomFor?.(most);
      await inner.start(ctx);
    },
    stop: () => {
      extra?.close();
      return inner?.stop() ?? Promise.resolve();
    },
    visitOver: (early, landing) => inner?.visitOver?.(early, landing),
    visitBack: () => inner?.visitBack?.(),
    noDart: (dart) => inner?.noDart?.(dart),
    touched: () => inner?.touched?.(),
    newGame: () => inner?.visitOver?.(),
    roomFor: (darts) => {
      most = darts;
      inner?.roomFor?.(darts);
    },
    lastFrameAt: () => lastFrame,
    looks: () => looked,
    doing: () => (inner ? "looking" : step === "starting the model" ? "model" : "runtime"),
    runs: () => ({ ...currentRuns(), ...(chip.is && { chip: chip.is }) }),
    wasLoadedAnew: () => isAnew,
    lookAt: async (picture) => {
      await (loading ??= load().catch((e: unknown) => {
        loading = null;
        throw e;
      }));
      const by = model!;
      by.resetCrop();
      try {
        // In one that doesn't show the board in its middle it looks elsewhere each time.
        for (let look = 0; look < PLACES; look++) {
          const found = await by.detect(picture);
          // Once more, now with the board as large as the model knows it.
          if (found.boardFound) return await by.detect(picture);
        }
        return await by.detect(picture);
      } finally {
        by.resetCrop();
      }
    },
  };
}
