import { Detector as ModelDetector, type DetectionResult } from "@knurl/detector-onnx";
import manifest from "@knurl/detector-onnx/model.json";
import { fromFrameDetector, type Detector } from "@knurl/protocol/detector";
import type * as Ort from "onnxruntime-web";
import { looksEmpty } from "./emptyFirst";
import { reportError } from "./errors";
import { LookLost, wasmInWorker, type ModelInWorker, type WorkerLike } from "./modelSession";

/** Where a self-hoster puts the model file (see docs/self-hosting.md); the name is versioned. */
export const MODEL_URL = `/models/${manifest.file}`;
/** ONNX Runtime's browser files, copied next to the app at build time (see vite.config.ts). */
const ORT_DIR = __KNURL_ORT_DIR__;
const ORT_MODULE = `${ORT_DIR}ort.webgpu.bundle.min.mjs`;

/** One frame without darts can be a miss. */
const EMPTY_FRAMES = 3;
/** More than a visit has: print on the board can look like a dart, and must not take the place of a real one. */
const MAX_TIPS = 10;

/** Model files of earlier versions, which a phone can still have in its browser's cache. */
const OLD_MODELS = ["knurl-darts-0.1.0.onnx"].filter((file) => file !== manifest.file);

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
      if (there.status === 404) await fetch(url, { cache: "reload" });
    } catch {
      // No connection: the next time will do.
    }
  }
}

/** The source id on throws from the camera model. */
export const MODEL_SOURCE = "knurl-onnx";

/**
 * Whether this server has the model file, or "unknown" when it gives no answer to that. The app shell answers unknown
 * paths in some setups, so an HTML answer means no.
 */
export async function modelInstalled(): Promise<boolean | "unknown"> {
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

export interface CameraModelDetector extends Detector<HTMLVideoElement> {
  visitOver: () => void;
  visitBack: () => void;
  /** A new game began: what is in the board is from before it. */
  newGame: () => void;
  /** When the model last looked at a frame (Date.now()), 0 before the first. */
  lastFrameAt: () => number;
  /** Lets go of the model. A later start loads it again. */
  dispose: () => void;
}

/** From the browser's own storage: it has the file since the first time. */
async function readModel(): Promise<Uint8Array> {
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`could not load the model again: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * For tests that compare the two: set before the page loads, the model runs in the page. There is no way to it for
 * people, and no address or setting that does it.
 */
const inPageForTest = () => (globalThis as { knurlModelInPage?: boolean }).knurlModelInPage === true;

const makeWorker = () =>
  new Worker(new URL("./modelWorker.ts", import.meta.url), { type: "module" }) as unknown as WorkerLike;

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
 * and that frame itself, for as long as the call lasts and until the events that follow from it. `onPicture` is
 * called when the picture is taken that it looks at: the game can go on before the answer comes.
 */
export function cameraModelDetector(
  onEmptyBoard: () => void,
  onFrame: (result: DetectionResult, video: HTMLVideoElement, frame: CanvasImageSource | null) => void,
  onPicture: () => void,
): CameraModelDetector {
  let emptyFrames = 0;
  let lastFrame = 0;
  let loading: Promise<Detector<HTMLVideoElement>> | null = null;
  let inner: Detector<HTMLVideoElement> | null = null;
  let step = "";
  let wasm: ModelInWorker | null = null;
  const load = async () => {
    step = "loading ONNX Runtime";
    const ort = (await import(/* @vite-ignore */ ORT_MODULE)) as typeof Ort;
    step = "starting the model";
    const paths = { ort: new URL(ORT_MODULE, location.href).href, wasm: new URL(ORT_DIR, location.href).href };
    ort.env.wasm.wasmPaths = paths.wasm;
    const mine = (wasm = wasmInWorker(ort, { makeWorker, readModel, ...paths }, (what, e) =>
      reportModelError(what, "wasm", e),
    ));
    // A phone on a stand doesn't move: start each frame from the board found in the one before.
    const model = await ModelDetector.create({
      model: MODEL_URL,
      ort: inPageForTest() ? ort : mine.ort,
      trackBoard: true,
      maxDarts: MAX_TIPS,
    });
    void dropOldModels();
    return fromFrameDetector<HTMLVideoElement>({
      id: MODEL_SOURCE,
      label: "Camera model",
      hasNewPicture: pictureCheck(),
      looksAtOnce: () => mine.where() === "wasm-worker",
      detector: {
        release: () => model.release(),
        async detect(video, stopped) {
          onPicture();
          // Rejects after a stop, so nothing below hears of an old frame.
          const seen = await model.detect(video, { stopped }).catch((e: unknown) => {
            if (e instanceof LookLost) return null;
            if (!stopped?.()) reportModelError("looking at a frame", model.backend, e);
            throw e;
          });
          if (!seen) return null;
          const r = seen.backend === "wasm" ? { ...seen, backend: mine.where() } : seen;
          lastFrame = Date.now();
          onFrame(r, video, model.lookedAt);
          emptyFrames = looksEmpty(r) ? emptyFrames + 1 : 0;
          if (emptyFrames >= EMPTY_FRAMES) onEmptyBoard();
          const tips = (darts: DetectionResult["darts"]) =>
            darts.map(({ boardX, boardY, segment, confidence }) => ({ boardX, boardY, segment, confidence }));
          return { boardFound: r.boardFound, darts: tips(r.darts), others: tips(r.others) };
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
      const mine = (loading ??= load());
      try {
        inner = await mine;
      } catch (e) {
        // Let the next start try again, for example after a network error.
        if (loading === mine) loading = null;
        // Someone left the page while it loaded, and that ends the worker.
        if (ctx.signal.aborted) return;
        reportModelError(step, "gpu" in navigator ? "has WebGPU" : "no WebGPU", e);
        throw e;
      }
      if (!ctx.signal.aborted) await inner.start(ctx);
    },
    stop: () => inner?.stop() ?? Promise.resolve(),
    visitOver: () => inner?.visitOver?.(),
    visitBack: () => inner?.visitBack?.(),
    newGame: () => inner?.visitOver?.(),
    lastFrameAt: () => lastFrame,
    dispose: () => {
      wasm?.dispose();
      loading = wasm = inner = null;
    },
  };
}
