/**
 * Runs the camera model outside the page, so that the page can draw and answer taps in the meantime. It knows nothing
 * about boards or darts: numbers in, numbers out. See modelSession.ts for the other side.
 */
import type * as Ort from "onnxruntime-web";

export type Ask = { id: number } & (
  { type: "start"; ort: string; wasm: string; model: Uint8Array } | { type: "run"; input: Float32Array; dims: number[] }
);
export type Answer =
  | { type: "done"; id: number; out?: Record<string, Float32Array> }
  | { type: "failed"; id: number; error: string }
  /** It is still there. A browser can stop a worker without telling the page. */
  | { type: "beat" };

const BEAT_MS = 1000;

// The page's types are used here too, and those of a worker don't go with them.
const scope = globalThis as unknown as {
  postMessage(answer: Answer): void;
  onmessage: ((e: { data: Ask }) => void) | null;
};

let ort: typeof Ort;
let session: Ort.InferenceSession;

async function answer(ask: Ask): Promise<Answer> {
  const { id } = ask;
  try {
    if (ask.type === "start") {
      ort = (await import(/* @vite-ignore */ ask.ort)) as typeof Ort;
      ort.env.wasm.wasmPaths = ask.wasm;
      session = await ort.InferenceSession.create(ask.model, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
      });
      return { type: "done", id };
    }
    const results = await session.run({ image: new ort.Tensor("float32", ask.input, ask.dims) });
    const out: Record<string, Float32Array> = {};
    for (const [name, value] of Object.entries(results)) out[name] = (await value.getData()) as Float32Array;
    return { type: "done", id, out };
  } catch (e) {
    return { type: "failed", id, error: e instanceof Error ? e.message : String(e) };
  }
}

let work = Promise.resolve();
scope.onmessage = ({ data }) => {
  work = work.then(async () => scope.postMessage(await answer(data)));
};
setInterval(() => scope.postMessage({ type: "beat" }), BEAT_MS);
