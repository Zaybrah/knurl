import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as Runtime from "./onnxRuntime";
import type { Build } from "./onnxRuntime";

const MODULE = `${__KNURL_ORT_DIR__}ort.jspi.bundle.min.mjs`;
let asked: string[];
let gone: string | null;
let made: Blob[];
/** As on a page that was just opened. */
let page: typeof Runtime;
/** Until when the camera works without the graphics card (see openNote.ts). */
let plain: number | null;
vi.mock("./openNote", () => ({ plainUntil: () => plain }));
/** Node itself doesn't know JSPI. */
const JSPI = { Suspending: class {}, promising: () => undefined, validate: () => true };
const open = async (search = "") => {
  vi.stubGlobal("location", { href: `https://knurl.test/r/ABC/camera${search}`, search });
  vi.resetModules();
  page = await import("./onnxRuntime");
};
beforeEach(async () => {
  [asked, gone, made] = [[], null, []];
  plain = null;
  loads.length = 0;
  vi.stubGlobal("WebAssembly", JSPI);
  await open();
  vi.stubGlobal("fetch", (url: string, { cache }: RequestInit) => {
    asked.push(`${cache} ${url}`);
    if (gone && url.includes(gone)) return Promise.reject(new TypeError("Failed to fetch"));
    return Promise.resolve(new Response(`the file ${url}`));
  });
  vi.spyOn(URL, "createObjectURL").mockImplementation((b) => `blob:${made.push(b as Blob)}`);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const loads: string[] = [];
const load = (url: string) => {
  loads.push(url);
  return Promise.resolve({ env: { wasm: {} } });
};

it("loads another one from what the browser kept, and goes on with that one", async () => {
  const { loadRuntime } = page;
  await loadRuntime(false, load);
  expect([loads, asked]).toEqual([[MODULE], []]);
  const other = await loadRuntime(true, load);
  expect(loads.at(-1)).toBe("blob:1");
  expect(await made[0]!.text()).toBe(`the file ${MODULE}`);
  expect(other.env.wasm.wasmPaths).toBe(`https://knurl.test${__KNURL_ORT_DIR__}`);
  expect(asked).toHaveLength(3);
  expect(asked.every((a) => a.startsWith("force-cache "))).toBe(true);
  // The camera page was opened again.
  await loadRuntime(false, load);
  expect(loads.at(-1)).toBe("blob:1");
  await loadRuntime(true, load);
  expect(loads.at(-1)).toBe("blob:2");
});

it.each([".bundle.", ".jspi.mjs", ".wasm"])(
  "says that a file isn't there, before it makes another one: %s",
  async (part) => {
    gone = part;
    await expect(page.loadRuntime(true, load)).rejects.toBeInstanceOf(page.NoFile);
    expect([loads, made]).toEqual([[], []]);
  },
);

it("knows whether the files are there: without a connection a build can't start, and that isn't its fault", async () => {
  expect(await page.canLoad()).toBe(true);
  expect(asked).toHaveLength(3);
  for (const part of [".bundle.", ".jspi.mjs", ".wasm"]) {
    gone = part;
    expect(await page.canLoad()).toBe(false);
  }
});

it("throws away what the service worker keeps of the build that doesn't work, once for each page", async () => {
  // The service worker isn't bundled with the page, so the name is in both.
  const name = /KEPT_FILES = "([^"]+)"/.exec(
    readFileSync(new URL("../public/sw-files.js", import.meta.url), "utf8"),
  )![1];
  const gone: string[] = [];
  const open_ = (n: string) =>
    Promise.resolve({ delete: (url: string) => Promise.resolve(gone.push(`${n} ${url.split("/").at(-1)}`) > 0) });
  vi.stubGlobal("caches", { open: open_ });
  await page.doubtRuntime();
  await page.doubtRuntime();
  const jspi = ["ort.jspi.bundle.min.mjs", "ort-wasm-simd-threaded.jspi.mjs", "ort-wasm-simd-threaded.jspi.wasm"];
  expect(gone).toEqual(jspi.map((file) => `${name} ${file}`));
  // The other one is another file, that can be broken as well.
  page.fallBack();
  await page.doubtRuntime();
  expect(gone).toHaveLength(6);
  expect(gone.slice(3).every((file) => /webgpu|asyncify/.test(file))).toBe(true);
  await open();
  vi.stubGlobal("caches", undefined);
  await page.doubtRuntime();
});

const module = (build: Build) =>
  `${__KNURL_ORT_DIR__}ort.${{ asyncify: "webgpu", jspi: "jspi", plain: "wasm" }[build]}.bundle.min.mjs`;

it.each<[string, Build | null]>([
  ["", null],
  ["?runtime=asyncify", "asyncify"],
  ["?runtime=jspi", "jspi"],
  ["?measure&runtime=plain", "plain"],
  ["?runtime=toString", null],
  ["?runtime=../x", null],
])("loads the build that the address asks for, and otherwise the usual one: %s", async (search, build) => {
  await open(search);
  expect(page.askedBuild()).toBe(build);
  await page.loadRuntime(false, load);
  const runs = build ? { build, asked: true } : { build: "jspi" };
  expect([loads, page.currentRuns()]).toEqual([[module(build ?? "jspi")], runs]);
});

it("works without the graphics card when the browser closed the page twice, unless the address asks for another", async () => {
  plain = 5;
  await open();
  await page.loadRuntime(false, load);
  expect([loads, page.currentRuns()]).toEqual([[module("plain")], { build: "plain", instead: "jspi", why: "closed" }]);
  // With another build the browser would close it again.
  expect([page.fallBack(), page.currentRuns().build]).toEqual([false, "plain"]);
  await open("?runtime=jspi");
  expect(page.currentRuns()).toEqual({ build: "jspi", asked: true });
});

it("hears how the last page ended just before it loads anything, and not after that", async () => {
  await open();
  let heard = 0;
  page.subscribeRuns(() => heard++);
  expect(page.currentRuns().build).toBe("jspi");
  plain = 5;
  page.settleBuild();
  expect([page.currentRuns().build, heard]).toEqual(["plain", 1]);
  plain = null;
  page.settleBuild();
  expect([page.currentRuns().build, heard]).toEqual(["plain", 1]);
});

it("goes once to the build that works everywhere when another one doesn't start, and says why", async () => {
  await open();
  let heard = 0;
  page.subscribeRuns(() => heard++);
  await page.loadRuntime(false, load);
  expect(page.fallBack()).toBe(true);
  expect(page.currentRuns()).toEqual({ build: "asyncify", instead: "jspi", why: "start" });
  // Not a copy inside the page: nothing of this one was loaded before.
  await page.loadRuntime(false, load);
  expect(loads).toEqual([module("jspi"), module("asyncify")]);
  expect([page.fallBack(), page.currentRuns().why, heard]).toEqual([false, "start", 1]);
  await open("?runtime=plain");
  expect([page.fallBack(), page.currentRuns()]).toEqual([
    true,
    { build: "asyncify", instead: "plain", why: "start", asked: true },
  ]);
});

it("doesn't try the jspi build in a browser that can't run it", async () => {
  for (const missing of ["Suspending", "promising", "validate"]) {
    vi.stubGlobal("WebAssembly", { ...JSPI, [missing]: missing === "validate" ? () => false : undefined });
    await open("?runtime=jspi");
    expect(page.currentRuns()).toEqual({ build: "asyncify", instead: "jspi", why: "browser", asked: true });
    // Nobody asked for it, so there is nothing to say.
    await open();
    expect(page.currentRuns()).toEqual({ build: "asyncify" });
  }
  await page.loadRuntime(false, load);
  expect(loads).toEqual([module("asyncify")]);
});

it("takes an answer that isn't the file, or half a file, for no file", async () => {
  const { keptFile, NoFile } = page;
  vi.stubGlobal("fetch", () => Promise.resolve(new Response("", { status: 404 })));
  await expect(keptFile("/x", (f) => f.text())).rejects.toThrow("/x: HTTP 404");
  vi.stubGlobal("fetch", () => Promise.resolve(new Response("half")));
  await expect(keptFile("/x", () => Promise.reject(new TypeError("network error")))).rejects.toBeInstanceOf(NoFile);
});
