import type * as Ort from "onnxruntime-web";
import { jspiFails, rememberJspiFails } from "./noJspi";
import { plainUntil } from "./openNote";

/** ONNX Runtime's browser files, copied next to the app at build time (see vite.config.ts). */
const DIR = __KNURL_ORT_DIR__;

/**
 * ONNX Runtime comes in builds: see docs/decisions/0010-builds-of-onnx-runtime.md. "jspi" is for a browser where WebAssembly
 * can wait for JavaScript, and "asyncify" does the same in every other one. "plain" has no graphics card. Safari optimises
 * what is used a lot some time after the start, and in WebKit that takes twice as much memory with asyncify as with the other
 * two. An iPhone closes a page that needs too much.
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
 * Which one runs. `instead`: the one that it should be, and `why` it isn't that one: this browser can't run it, it didn't
 * start (now, or in the last 12 hours), or the browser closed the page twice soon after it opened. `asked`: the address asks for a build.
 */
export interface Runs {
  build: Build;
  instead?: Build;
  why?: "browser" | "start" | "closed";
  asked?: true;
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
function first(): Runs {
  const asked = askedBuild();
  const usual = knowsJspi() ? "jspi" : "asyncify";
  if (asked === "jspi" && usual !== asked) return { build: usual, instead: asked, why: "browser", asked: true };
  if (asked) return { build: asked, asked: true };
  if (plainUntil() !== null) return { build: "plain", instead: usual, why: "closed" };
  return usual === "jspi" && jspiFails() ? { build: "asyncify", instead: usual, why: "start" } : { build: usual };
}
export const currentRuns = (): Runs => (runs ??= first());
const change = (to: Runs) => {
  runs = to;
  for (const listener of listeners) listener();
};
let isSettled = false;
/** Just before the first one is loaded: by now it is known how the last page ended. */
export function settleBuild(): void {
  if (isSettled) return;
  isSettled = true;
  const now = first();
  if (now.build !== currentRuns().build) change(now);
}
/**
 * This build doesn't start: from now on the one that works in every browser. False when it was that one already, or when
 * it was chosen because the browser closes the page: with the other one it would do that again.
 */
export function fallBack(): boolean {
  const { build, why, asked } = currentRuns();
  if (build === "asyncify" || why === "closed") return false;
  change({ build: "asyncify", instead: build, why: "start", ...(asked && { asked }) });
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

const doubted = new Set<Build>();
/**
 * This build couldn't be loaded or started. What public/sw-files.js keeps of it can be broken, so the next time it is
 * downloaded again. Only once: mostly it is something else, such as a phone that is short of memory.
 */
export async function doubtRuntime(): Promise<void> {
  const { build } = currentRuns();
  if (doubted.has(build)) return;
  doubted.add(build);
  try {
    const kept = await caches.open("knurl-onnx-runtime");
    const { module, parts } = FILES[build];
    await Promise.all([module, ...parts].map((file) => kept.delete(new URL(DIR + file, location.href).href)));
  } catch {
    // Without a storage nothing is kept.
  }
}

const isThere = (file: Response) => Promise.resolve(void file.body?.cancel());
/** Whether all files of this build are there. Without a connection they may not be, and that says nothing about the build. */
export async function canLoad(): Promise<boolean> {
  const { module, parts } = FILES[currentRuns().build];
  const files = [module, ...parts].map((file) => keptFile(DIR + file, isThere));
  return Promise.all(files).then(
    () => true,
    () => false,
  );
}

const hasCard = async () => {
  const { gpu } = navigator as { gpu?: { requestAdapter: () => Promise<unknown> } };
  return !!(await gpu?.requestAdapter().catch(() => null));
};
/**
 * The model runs on the processor (`wasm`) in the jspi build, and there is a graphics card. So that one doesn't work in this
 * build. Unless the page asked for the processor itself, because the card had failed.
 */
export const missesCard = async (backend: string, onlyProcessor: boolean): Promise<boolean> =>
  !onlyProcessor && currentRuns().build === "jspi" && backend === "wasm" && (await hasCard());

/**
 * Starts something with this build, and with the one that works in every browser when it doesn't start. `anew`: the one that
 * the page had is broken. `failed` hears of the build that didn't start. When the other one does, the phone remembers that,
 * unless the address asked for this one: that is only a try.
 */
export async function startAny<T>(
  start: (anew: boolean) => Promise<T>,
  anew: boolean,
  failed: (build: Build, e: unknown) => void,
): Promise<T> {
  let jspiFailed = false;
  for (let isOver = anew; ; isOver = false) {
    try {
      const started = await start(isOver);
      if (jspiFailed) rememberJspiFails();
      return started;
    } catch (e) {
      if (!(await canLoad())) throw e;
      const { build, asked } = currentRuns();
      await doubtRuntime();
      if (!fallBack()) throw e;
      jspiFailed = build === "jspi" && !asked && !anew;
      failed(build, e);
    }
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
