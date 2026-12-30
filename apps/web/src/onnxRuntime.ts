import type * as Ort from "onnxruntime-web";

/** ONNX Runtime's browser files, copied next to the app at build time (see vite.config.ts). */
const DIR = __KNURL_ORT_DIR__;
const MODULE = `${DIR}ort.webgpu.bundle.min.mjs`;
/** What it loads by itself when a model starts. */
const PARTS = ["ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm"];

/** There is no connection, and the browser hasn't kept this file. */
export class NoFile extends Error {}

/** The file as the browser kept it, so that this also works without a connection. */
export async function keptFile<T>(url: string, read: (file: Response) => Promise<T>): Promise<T> {
  try {
    const file = await fetch(url, { cache: "force-cache" });
    if (!file.ok) throw new Error(`HTTP ${file.status}`);
    return await read(file);
  } catch (e) {
    throw new NoFile(`${url}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

let isDoubted = false;
/**
 * It couldn't be loaded or started. What public/sw-files.js keeps of it can be broken, so the next time it is downloaded
 * again. Only once: mostly it is something else, such as a phone that is short of memory.
 */
export async function doubtRuntime(): Promise<void> {
  if (isDoubted) return;
  isDoubted = true;
  try {
    await caches.delete("knurl-onnx-runtime");
  } catch {
    // Without a storage nothing is kept.
  }
}

/** Where the one is that works. */
let address = MODULE;

/**
 * `anew`: the one before is broken, so from now on another one, with memory of its own. A browser keeps a module for as
 * long as the page is open, so that takes another address: one inside the page, with the same file. The broken one keeps
 * its memory too.
 */
export async function loadRuntime(
  anew = false,
  load: (url: string) => Promise<unknown> = (url) => import(/* @vite-ignore */ url),
): Promise<typeof Ort> {
  if (anew) {
    const isThere = (file: Response) => Promise.resolve(void file.body?.cancel());
    const [text] = await Promise.all([
      keptFile(MODULE, (file) => file.text()),
      ...PARTS.map((part) => keptFile(DIR + part, isThere)),
    ]);
    address = URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
  }
  const ort = (await load(address)) as typeof Ort;
  ort.env.wasm.wasmPaths = new URL(DIR, location.href).href;
  return ort;
}
