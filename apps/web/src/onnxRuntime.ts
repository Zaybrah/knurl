import type * as Ort from "onnxruntime-web";

/** ONNX Runtime's browser files, copied next to the app at build time (see vite.config.ts). */
const DIR = __KNURL_ORT_DIR__;

/**
 * ONNX Runtime comes in builds. "asyncify" is what every phone gets. "jspi" does the same in a browser where WebAssembly can
 * wait for JavaScript. "plain" has no graphics card. Safari optimises what is used a lot some time after the start, and in
 * WebKit that takes twice as much memory with asyncify as with the other two. An iPhone closes a page that needs too much.
 */
export type Build = "asyncify" | "jspi" | "plain";
/** Its module, and what that loads by itself when a model starts. */
const FILES: Record<Build, { module: string; parts: string[] }> = {
  asyncify: {
    module: "ort.webgpu.bundle.min.mjs",
    parts: ["ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm"],
  },
  jspi: {
    module: "ort.jspi.bundle.min.mjs",
    parts: ["ort-wasm-simd-threaded.jspi.mjs", "ort-wasm-simd-threaded.jspi.wasm"],
  },
  plain: {
    module: "ort.wasm.bundle.min.mjs",
    parts: ["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"],
  },
};

/**
 * Which one runs. `instead`: the one that was asked for, and `why` it isn't that one: this browser can't run it, it didn't
 * start, or it stopped working.
 */
export interface Runs {
  build: Build;
  instead?: Build;
  why?: "browser" | "start" | "broke";
}

/** The one in the address, such as /r/K7QP2M/camera?runtime=jspi. For that one page, to try it on a phone. */
export function askedBuild(): Build | null {
  const asked = new URLSearchParams(location.search).get("runtime") ?? "";
  return Object.hasOwn(FILES, asked) ? (asked as Build) : null;
}

/** A module that is only valid with the exceptions that this build uses: `try_table`, and a local of the type `exnref`. */
const EXCEPTIONS = [
  ...[0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 10, 1, 8, 1, 1, 105, 31, 64, 0, 11, 11],
];
export function knowsJspi(): boolean {
  const { Suspending, promising, validate } = WebAssembly as typeof WebAssembly & Record<string, unknown>;
  return typeof Suspending === "function" && typeof promising === "function" && validate(new Uint8Array(EXCEPTIONS));
}

let runs: Runs | null = null;
const listeners = new Set<() => void>();
export const subscribeRuns = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export function currentRuns(): Runs {
  if (runs) return runs;
  const asked = askedBuild() ?? "asyncify";
  const isMissing = asked === "jspi" && !knowsJspi();
  return (runs = isMissing ? { build: "asyncify", instead: asked, why: "browser" } : { build: asked });
}
/** Another build than the usual one doesn't work: the usual one, from now on. False when it was that one already. */
export function fallBack(why: "start" | "broke"): boolean {
  const { build } = currentRuns();
  if (build === "asyncify") return false;
  runs = { build: "asyncify", instead: build, why };
  for (const listener of listeners) listener();
  return true;
}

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

/** Where the one is that works, of which build. */
let address: { build: Build; url: string } | null = null;

/**
 * `anew`: the one before is broken, so from now on another one, with memory of its own. A browser keeps a module for as
 * long as the page is open, so that takes another address: one inside the page, with the same file. The broken one keeps
 * its memory too.
 */
export async function loadRuntime(
  anew = false,
  load: (url: string) => Promise<unknown> = (url) => import(/* @vite-ignore */ url),
): Promise<typeof Ort> {
  const { build } = currentRuns();
  const { module, parts } = FILES[build];
  if (anew) {
    const isThere = (file: Response) => Promise.resolve(void file.body?.cancel());
    const [text] = await Promise.all([
      keptFile(DIR + module, (file) => file.text()),
      ...parts.map((part) => keptFile(DIR + part, isThere)),
    ]);
    address = { build, url: URL.createObjectURL(new Blob([text], { type: "text/javascript" })) };
  }
  if (address?.build !== build) address = { build, url: DIR + module };
  const ort = (await load(address.url)) as typeof Ort;
  ort.env.wasm.wasmPaths = new URL(DIR, location.href).href;
  return ort;
}
