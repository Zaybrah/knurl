import { runOf, startIn } from "@knurl/detector-onnx";
import { aboutPhone } from "./aboutPhone";
import { currentRuns, keptFile, loadRuntime, settleBuild } from "./onnxRuntime";

/**
 * /speed-test: how long a look takes with the network of now and with two larger ones, in full and in half precision. Each in
 * a page load of its own, because WebAssembly never gives its memory back while a page is open. So what was measured is kept
 * in the browser, and nothing is sent.
 */
export interface Network {
  name: string;
  half: boolean;
  /** In the folder of trial models on the server, with random weights. One that is made anew gets a number of its own. */
  file: string;
  mb: number;
  /** On the processor, with so many cores of it. */
  cores?: number;
}
/** In half precision and in full: the lighter one first, because a phone that is short of memory closes the page. */
const both = (name: string, nth: number, half: number, full: number): Network[] => [
  { name: `${name}, half`, half: true, file: `knurl-darts-0.0.${nth}.onnx`, mb: half },
  { name: `${name}, full`, half: false, file: `knurl-darts-0.0.${nth + 1}.onnx`, mb: full },
];
const NOW = both("Now", 901, 6, 12);
/** EfficientNet-B2. */
const B2 = both("B2", 907, 15, 29);
/** From small to large. */
export const NETWORKS: readonly Network[] = [...NOW, ...B2, ...both("Large", 905, 48, 96)];
/** It isn't measured any more, but a device can still show what it took. */
const BEFORE = both("Middle", 903, 23, 45);

/**
 * Only a part of it, with `?b2` or `?cores` in the address. "b2": for who measured the others already. "cores": what the one
 * of now does on the processor. The camera page uses one core of that.
 */
const LISTS = {
  b2: [...NOW, ...B2],
  cores: [1, 2, 4].map((cores): Network => ({ ...NOW[1]!, name: cores === 1 ? "1 core" : `${cores} cores`, cores })),
};
export type List = keyof typeof LISTS;
export const askedList = (): List | undefined => {
  const asked = new URLSearchParams(location.search);
  return (Object.keys(LISTS) as List[]).find((list) => asked.has(list));
};
/** The same file can be there more than once. */
const idOf = ({ file, cores }: Network) => (cores ? `${file}#${cores}` : file);

export type Result =
  /** In ms. `middle` and `slow`: the middle one and the slowest 1 in 10 of so many looks. `start`: with its first look. */
  | { is: "ok"; middle: number; slow: number; looks: number; start: number }
  | { is: "closed" | "no-answer" }
  | { is: "failed"; why: string };

export interface Device {
  /** "iPhone · Safari 27.1" */
  name: string;
  webgpu: boolean;
  half: boolean;
  chip: string;
  build: string;
  /** What it measures, when that isn't all of it. */
  list?: List;
  /** How many it has, when it measures those. */
  cores?: number;
}

export interface SpeedState {
  /** When it last wrote something down. */
  at: number;
  device: Device;
  /** See idOf, in their order. The last is the first one again: on a warm phone it's slower. */
  steps: string[];
  results: Result[];
  /** It goes on by itself after a load. */
  isOn: boolean;
  /** The next one has begun, in the page that wrote this. */
  isBusy: boolean;
}

/** What this device can run. */
export const networksFor = ({ half, list }: Pick<Device, "half" | "list">): Network[] =>
  (list ? LISTS[list] : NETWORKS).filter((n) => half || !n.half);
const networkOf = (id: string): Network | undefined =>
  [...NETWORKS, ...BEFORE, ...LISTS.cores].find((n) => idOf(n) === id);
export const megabytesFor = (device: Pick<Device, "half" | "list">): number => {
  const all = networksFor(device);
  return [...all, all[0]!].reduce((sum, n) => sum + n.mb, 0);
};

export function begin(device: Device, now: number): SpeedState {
  const all = networksFor(device).map(idOf);
  return { at: now, device, steps: [...all, all[0]!], results: [], isOn: true, isBusy: false };
}
/** The next one begins. Written down before that, so that the next page knows it when this one is closed. */
export const busy = (s: SpeedState, now: number): SpeedState => ({ ...s, at: now, isBusy: true });
export function done(s: SpeedState, result: Result, now: number): SpeedState {
  const results = [...s.results, result];
  return { ...s, at: now, results, isBusy: false, isOn: s.isOn && results.length < s.steps.length };
}

/** So long after the last thing it wrote, somebody opens the page again and isn't waiting for it. */
const GOES_ON_MS = 10 * 60_000;
/** How a page goes on with what the one before it wrote down. */
export function resume(s: SpeedState, now: number): SpeedState {
  const next = s.isBusy ? done(s, { is: "closed" }, s.at) : s;
  return { ...next, isOn: next.isOn && now - s.at < GOES_ON_MS };
}

const KEY = "knurl.speedTest";
export function keep(s: SpeedState): void {
  localStorage.setItem(KEY, JSON.stringify(s));
}
export function kept(): SpeedState | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as SpeedState | null;
    // Of another version of this page.
    return s?.steps.every(networkOf) ? s : null;
  } catch {
    return null;
  }
}

/** Of at least one. */
export function timesOf(all: readonly number[]): { middle: number; slow: number } {
  const sorted = [...all].sort((a, b) => a - b);
  return { middle: sorted[sorted.length >> 1]!, slow: sorted[Math.ceil(0.9 * sorted.length) - 1]! };
}

/** By how much the first one was slower at the end, as a part of it. Null when that isn't known. */
export function slowerAtEnd({ steps, results }: SpeedState): number | null {
  const [first, last] = [results[0], results[steps.length - 1]];
  return first?.is === "ok" && last?.is === "ok" ? last.middle / first.middle - 1 : null;
}

export function resultText(r: Result | undefined): string {
  if (!r) return "not measured";
  if (r.is === "ok") return `${Math.round(r.middle)} ms, slowest 1 in 10: ${Math.round(r.slow)} ms`;
  if (r.is === "failed") return `didn't work: ${r.why}`;
  return r.is === "closed" ? "the page was closed" : "no answer";
}
export const stepName = ({ steps }: SpeedState, i: number): string =>
  networkOf(steps[i]!)!.name + (i === steps.length - 1 ? ", again" : "");

/** All of it, to read out or to copy. */
export function reportOf(s: SpeedState): string {
  const { name, webgpu, half, chip, build, cores } = s.device;
  return [
    `Knurl speed test, ${new Date(s.at).toISOString().slice(0, 16).replace("T", " ")} UTC`,
    name,
    `WebGPU: ${webgpu ? `yes${chip && ` (${chip})`}` : "no, on the processor"} · half precision: ${half ? "yes" : "no"} · ONNX Runtime: ${build}${cores ? ` · cores: ${cores}` : ""}`,
    ...s.steps.map((_, i) => {
      const r = s.results[i];
      const more = r?.is === "ok" ? ` (${r.looks} looks, start ${(r.start / 1000).toFixed(1)} s)` : "";
      return `${stepName(s, i)}: ${resultText(r)}${more}`;
    }),
  ].join("\n");
}

interface Adapter {
  features: ReadonlySet<string>;
  info?: { vendor?: string; architecture?: string; description?: string };
}
export async function deviceNow(): Promise<Device> {
  settleBuild();
  const { build } = currentRuns();
  const list = askedList();
  const { gpu } = navigator as { gpu?: { requestAdapter: () => Promise<Adapter | null> } };
  // The plain build has no graphics chip.
  const adapter = build === "plain" ? null : ((await gpu?.requestAdapter().catch(() => null)) ?? null);
  const { model, system, systemVersion, browser, browserVersion } = await aboutPhone();
  const words = (...all: (string | undefined)[]) => all.filter(Boolean).join(" ");
  return {
    name: [model, words(system, systemVersion), words(browser, browserVersion)].filter(Boolean).join(" · "),
    webgpu: adapter !== null,
    half: adapter?.features.has("shader-f16") ?? false,
    chip: words(adapter?.info?.vendor, adapter?.info?.architecture, adapter?.info?.description),
    build,
    ...(list && { list }),
    ...(list === "cores" && { cores: navigator.hardwareConcurrency }),
  };
}

const LOOKS = 50;
/** After the first look, which makes the programs for the chip. */
const NOT_COUNTED = 5;
/** A slow device stops here, once it has enough of them. */
const MOST_MS = 30_000;
const ENOUGH = 10;
/** Safari can stop the graphics chip without a word to the page. */
const ANSWERS_MS = { start: 120_000, look: 30_000 };
const SIDE = 640;
class NoAnswer extends Error {}

export async function inTime<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new NoAnswer()), ms)));
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Never twice in memory. The server lets browsers keep it for a year, and that would be 230 MB for a few minutes. */
async function download(file: string, say: (text: string) => void): Promise<Uint8Array> {
  const res = await fetch(`/models/${file}`, { cache: "no-store" });
  if (!res.ok || (res.headers.get("content-type") ?? "").includes("text/html"))
    throw new Error("the file isn't on the server");
  const size = Number(res.headers.get("content-length"));
  if (!size || !res.body || res.headers.has("content-encoding")) return new Uint8Array(await res.arrayBuffer());
  const all = new Uint8Array(size);
  const reader = res.body.getReader();
  for (let at = 0; ;) {
    const { done, value } = await reader.read();
    if (done) return all;
    all.set(value, at);
    at += value.length;
    say(`Downloading, ${Math.round(at / 1e6)} of ${Math.round(size / 1e6)} MB`);
  }
}

/**
 * So many cores of the processor, before anything starts. A browser only runs the file of the other threads when that has the
 * headers of this page too, and one that it kept doesn't have them. A copy inside the page always does.
 */
async function takeCores(ort: Awaited<ReturnType<typeof loadRuntime>>, cores: number, build: string): Promise<void> {
  // Otherwise it takes more by itself on this page, and the camera page has one.
  ort.env.wasm.numThreads = cores;
  if (cores === 1) return;
  if (!crossOriginIsolated) throw new Error("this browser doesn't allow more cores here");
  const file = `${__KNURL_ORT_DIR__}ort-wasm-simd-threaded${build === "plain" ? "" : `.${build}`}`;
  const script = await keptFile(`${file}.mjs`, (res) => res.text());
  ort.env.wasm.wasmPaths = {
    mjs: URL.createObjectURL(new Blob([script], { type: "text/javascript" })),
    wasm: new URL(`${file}.wasm`, location.href).href,
  };
}

/** One network, in the same way as the camera page runs it. Never fails. */
export async function measure(id: string, { webgpu, build }: Device, say: (text: string) => void): Promise<Result> {
  const { file, cores } = networkOf(id)!;
  let isAway = false;
  const away = () => (isAway ||= document.visibilityState !== "visible");
  document.addEventListener("visibilitychange", away);
  try {
    say("Downloading");
    const model = await download(file, say);
    const ort = await loadRuntime();
    await takeCores(ort, cores ?? 1, build);
    away();
    say("Starting");
    const began = performance.now();
    const session = await inTime(startIn(ort, model, webgpu && !cores ? "webgpu" : "wasm"), ANSWERS_MS.start);
    // It goes on with one by itself when it can't get more.
    if (cores && ort.env.wasm.numThreads !== cores) throw new Error("it didn't get more cores");
    const run = runOf(ort, session);
    const picture = Float32Array.from({ length: 3 * SIDE * SIDE }, () => Math.random());
    await inTime(run(picture), ANSWERS_MS.start);
    const start = performance.now() - began;
    const all: number[] = [];
    const from = performance.now();
    for (let i = -NOT_COUNTED; i < LOOKS; i++) {
      const at = performance.now();
      await inTime(run(picture), ANSWERS_MS.look);
      if (i >= 0) all.push(performance.now() - at);
      say(`Measuring, ${all.length} of ${LOOKS}`);
      // A browser does less for a page that nobody sees.
      if (isAway) return { is: "failed", why: "the page was out of view" };
      if (all.length >= ENOUGH && performance.now() - from > MOST_MS) break;
      // The page draws in between, as on the camera page.
      await new Promise((next) => setTimeout(next));
    }
    return { is: "ok", ...timesOf(all), looks: all.length, start };
  } catch (e) {
    if (e instanceof NoAnswer) return { is: "no-answer" };
    return { is: "failed", why: (e instanceof Error ? e.message : String(e)).slice(0, 160) };
  } finally {
    document.removeEventListener("visibilitychange", away);
  }
}
