import type * as Ort from "onnxruntime-web";

/** ONNX Runtime's browser files, copied next to the app at build time (see vite.config.ts). */
const DIR = __KNURL_ORT_DIR__;
/** How often it was loaded anew. */
let times = 0;

/**
 * `anew`: the one before is broken, so from now on another one, with memory of its own. A browser keeps a module for as
 * long as the page is open, so that takes another address. The broken one keeps its memory too.
 */
export async function loadRuntime(anew = false): Promise<typeof Ort> {
  if (anew) times++;
  const address = `${DIR}ort.webgpu.bundle.min.mjs${times > 0 ? `?anew=${times}` : ""}`;
  const ort = (await import(/* @vite-ignore */ address)) as typeof Ort;
  ort.env.wasm.wasmPaths = new URL(DIR, location.href).href;
  return ort;
}
