import type * as Ort from "onnxruntime-web";

/** ONNX Runtime's browser files, copied next to the app at build time (see vite.config.ts). */
const DIR = __KNURL_ORT_DIR__;
let module = `${DIR}ort.webgpu.bundle.min.mjs`;

/**
 * `anew`: the first one is broken, so from now on another one, with memory of its own. A browser keeps a module for as
 * long as the page is open, so that takes another address. The first one keeps its memory too, so there is only one more.
 */
export async function loadRuntime(anew = false): Promise<typeof Ort> {
  if (anew && !module.endsWith("?anew")) module += "?anew";
  const ort = (await import(/* @vite-ignore */ module)) as typeof Ort;
  ort.env.wasm.wasmPaths = new URL(DIR, location.href).href;
  return ort;
}
