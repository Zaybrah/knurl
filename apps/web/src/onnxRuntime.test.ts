import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as Runtime from "./onnxRuntime";
import type { Build } from "./onnxRuntime";

const MODULE = `${__KNURL_ORT_DIR__}ort.webgpu.bundle.min.mjs`;
let asked: string[];
let gone: string | null;
let made: Blob[];
/** As on a page that was just opened. */
let page: typeof Runtime;
/** Node itself doesn't know JSPI. */
const JSPI = { Suspending: class {}, promising: () => undefined, validate: () => true };
const open = async (search = "") => {
  vi.stubGlobal("location", { href: `https://knurl.test/r/ABC/camera${search}`, search });
  vi.resetModules();
  page = await import("./onnxRuntime");
};
beforeEach(async () => {
  [asked, gone, made] = [[], null, []];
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

it.each([".bundle.", ".asyncify.mjs", ".wasm"])(
  "says that a file isn't there, before it makes another one: %s",
  async (part) => {
    gone = part;
    await expect(page.loadRuntime(true, load)).rejects.toBeInstanceOf(page.NoFile);
    expect([loads, made]).toEqual([[], []]);
  },
);

it("throws away what the service worker keeps of it, once for each page", async () => {
  // The service worker isn't bundled with the page, so the name is in both.
  const name = /KEPT_FILES = "([^"]+)"/.exec(
    readFileSync(new URL("../public/sw-files.js", import.meta.url), "utf8"),
  )![1];
  const gone: string[] = [];
  vi.stubGlobal("caches", { delete: (n: string) => Promise.resolve(gone.push(n) > 0) });
  await page.doubtRuntime();
  await page.doubtRuntime();
  expect(gone).toEqual([name]);
  await open();
  vi.stubGlobal("caches", undefined);
  await page.doubtRuntime();
});

const module = (build: Build) =>
  `${__KNURL_ORT_DIR__}ort.${{ asyncify: "webgpu", jspi: "jspi", plain: "wasm" }[build]}.bundle.min.mjs`;

it.each<[string, Build]>([
  ["", "asyncify"],
  ["?runtime=asyncify", "asyncify"],
  ["?runtime=jspi", "jspi"],
  ["?measure&runtime=plain", "plain"],
  ["?runtime=toString", "asyncify"],
  ["?runtime=../x", "asyncify"],
])("loads the build that the address asks for: %s", async (search, build) => {
  await open(search);
  expect(page.askedBuild()).toBe(build === "asyncify" && !search.endsWith("=asyncify") ? null : build);
  await page.loadRuntime(false, load);
  expect([loads, page.currentRuns()]).toEqual([[module(build)], { build }]);
});

it("goes to the usual build once when another one doesn't work, and says why", async () => {
  await open("?runtime=jspi");
  let heard = 0;
  page.subscribeRuns(() => heard++);
  await page.loadRuntime(false, load);
  expect(page.fallBack("start")).toBe(true);
  expect(page.currentRuns()).toEqual({ build: "asyncify", instead: "jspi", why: "start" });
  // Not a copy inside the page: nothing of this one was loaded before.
  await page.loadRuntime(false, load);
  expect(loads).toEqual([module("jspi"), module("asyncify")]);
  expect([page.fallBack("broke"), page.currentRuns().why, heard]).toEqual([false, "start", 1]);
  // The other way round there is nothing to go to.
  await open();
  expect([page.fallBack("start"), page.currentRuns()]).toEqual([false, { build: "asyncify" }]);
});

it("takes the usual build anew when another one breaks, from what the browser kept", async () => {
  await open("?runtime=plain");
  await page.loadRuntime(false, load);
  page.fallBack("broke");
  await page.loadRuntime(true, load);
  expect([loads.at(-1), await made[0]!.text()]).toEqual(["blob:1", `the file ${MODULE}`]);
  expect(asked.filter((a) => !/webgpu|asyncify/.test(a))).toEqual([]);
});

it("doesn't try the jspi build in a browser that can't run it", async () => {
  for (const missing of ["Suspending", "promising", "validate"]) {
    vi.stubGlobal("WebAssembly", { ...JSPI, [missing]: missing === "validate" ? () => false : undefined });
    await open("?runtime=jspi");
    expect(page.currentRuns()).toEqual({ build: "asyncify", instead: "jspi", why: "browser" });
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
