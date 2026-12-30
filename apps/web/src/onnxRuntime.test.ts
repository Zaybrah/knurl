import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keptFile, loadRuntime, NoFile } from "./onnxRuntime";

const MODULE = `${__KNURL_ORT_DIR__}ort.webgpu.bundle.min.mjs`;
let asked: string[];
let gone: string | null;
let made: Blob[];
beforeEach(() => {
  [asked, gone, made] = [[], null, []];
  vi.stubGlobal("location", { href: "https://knurl.test/r/ABC/camera" });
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
    const before = loads.length;
    gone = part;
    await expect(loadRuntime(true, load)).rejects.toBeInstanceOf(NoFile);
    expect([loads.length, made]).toEqual([before, []]);
  },
);

it("throws away what the service worker keeps of it, once for each page", async () => {
  const { doubtRuntime } = await import("./onnxRuntime");
  // The service worker isn't bundled with the page, so the name is in both.
  const name = /KEPT_FILES = "([^"]+)"/.exec(
    readFileSync(new URL("../public/sw-files.js", import.meta.url), "utf8"),
  )![1];
  const gone: string[] = [];
  vi.stubGlobal("caches", { delete: (n: string) => Promise.resolve(gone.push(n) > 0) });
  await doubtRuntime();
  await doubtRuntime();
  expect(gone).toEqual([name]);
  vi.resetModules();
  vi.stubGlobal("caches", undefined);
  await (await import("./onnxRuntime")).doubtRuntime();
});

it("takes an answer that isn't the file, or half a file, for no file", async () => {
  vi.stubGlobal("fetch", () => Promise.resolve(new Response("", { status: 404 })));
  await expect(keptFile("/x", (f) => f.text())).rejects.toThrow("/x: HTTP 404");
  vi.stubGlobal("fetch", () => Promise.resolve(new Response("half")));
  await expect(keptFile("/x", () => Promise.reject(new TypeError("network error")))).rejects.toBeInstanceOf(NoFile);
});
