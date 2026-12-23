import manifest from "@knurl/detector-onnx/model.json";
import { fromFrameDetector, type Detector } from "@knurl/protocol/detector";
import type * as Ort from "onnxruntime-web";

/** Where a self-hoster puts the model file (see docs/self-hosting.md); the name is versioned. */
export const MODEL_URL = `/models/${manifest.file}`;
/** ONNX Runtime's browser files, copied next to the app at build time (see vite.config.ts). */
const ORT_DIR = __KNURL_ORT_DIR__;
const ORT_MODULE = `${ORT_DIR}ort.webgpu.bundle.min.mjs`;

/** One frame without darts can be a miss. */
const EMPTY_FRAMES = 3;

/** The source id on throws from the camera model. */
export const MODEL_SOURCE = "knurl-onnx";

/**
 * Whether this server has the model file. The app shell answers unknown paths in some setups, so an
 * HTML answer means no.
 */
export async function modelInstalled(): Promise<boolean> {
  try {
    const res = await fetch(MODEL_URL, { method: "HEAD", cache: "no-store" });
    return res.ok && !(res.headers.get("content-type") ?? "").includes("text/html");
  } catch {
    return false;
  }
}

/**
 * The camera model as a Detector. ONNX Runtime and the model are only downloaded when it first starts,
 * so pages that never use it don't pay for them, and they stay loaded for later starts. `onEmptyBoard` is called
 * when it sees the board without darts for a few frames.
 */
export function cameraModelDetector(onEmptyBoard: () => void): Detector<HTMLVideoElement> {
  let emptyFrames = 0;
  let loading: Promise<Detector<HTMLVideoElement>> | null = null;
  let inner: Detector<HTMLVideoElement> | null = null;
  const load = async () => {
    const ort = (await import(/* @vite-ignore */ ORT_MODULE)) as typeof Ort;
    ort.env.wasm.wasmPaths = new URL(ORT_DIR, location.href).href;
    const { Detector } = await import("@knurl/detector-onnx");
    // A phone on a stand doesn't move: start each frame from the board found in the one before.
    const model = await Detector.create({ model: MODEL_URL, ort, trackBoard: true });
    return fromFrameDetector<HTMLVideoElement>({
      id: MODEL_SOURCE,
      label: "Camera model",
      detector: {
        async detect(video) {
          const r = await model.detect(video);
          emptyFrames = r.boardFound && r.darts.length === 0 ? emptyFrames + 1 : 0;
          if (emptyFrames >= EMPTY_FRAMES) onEmptyBoard();
          return {
            boardFound: r.boardFound,
            darts: r.darts.map((d) => ({
              boardX: d.boardX,
              boardY: d.boardY,
              segment: d.segment,
              confidence: d.confidence,
            })),
          };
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
        throw e;
      }
      if (!ctx.signal.aborted) await inner.start(ctx);
    },
    stop: () => inner?.stop() ?? Promise.resolve(),
  };
}
