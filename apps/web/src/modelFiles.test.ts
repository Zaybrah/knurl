import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as Files from "./modelFiles";

const URL_A = "/models/a-1.0.0.onnx";
const URL_B = "/models/b-1.0.0.onnx";
/** What the browser keeps, also after a reload. */
let kept: Map<string, { bytes: ArrayBuffer; headers: Headers }>;
let downloads: string[];
let answer: () => Response;
let storage: { put?: () => Promise<void>; open?: () => Promise<never>; match?: () => Promise<never> };
const at = (url: string) => new URL(url, "https://knurl.test").href;
const bytes = (file: ArrayBuffer) => new TextDecoder().decode(file);

/** The page as it is after a reload. */
async function page(): Promise<typeof Files> {
  vi.resetModules();
  return import("./modelFiles");
}
beforeEach(() => {
  kept = new Map();
  downloads = [];
  storage = {};
  answer = () => new Response("the model");
  vi.stubGlobal("fetch", (url: string) => (downloads.push(url), Promise.resolve(answer())));
  // What a test before this one still writes stays with that one.
  const mine = kept;
  const cache = {
    match: (url: string) =>
      storage.match?.() ??
      Promise.resolve(mine.has(at(url)) ? new Response(mine.get(at(url))!.bytes, mine.get(at(url))) : undefined),
    put: async (url: string, file: Response) => {
      await storage.put?.();
      mine.set(at(url), { headers: file.headers, bytes: await file.arrayBuffer() });
    },
    delete: (url: string) => Promise.resolve(mine.delete(at(url))),
    keys: () => Promise.resolve([...mine.keys()].map((url) => ({ url }))),
  };
  vi.stubGlobal("caches", { open: () => storage.open?.() ?? Promise.resolve(cache) });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
/** Nobody waits for the storing, and on a busy computer it can take longer than the rest. */
const isKept = (models: number) => vi.waitFor(() => expect(kept.size).toBe(models), { interval: 5 });
/** For what may not happen: then there is nothing to wait for. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

it("downloads a model once, also when it is asked for forty times, and after a reload", async () => {
  const { modelFile } = await page();
  const [a, b] = await Promise.all([modelFile(URL_A), modelFile(URL_A)]);
  expect([bytes(a), bytes(b)]).toEqual(["the model", "the model"]);
  await isKept(1);
  for (let i = 0; i < 40; i++) expect(bytes(await modelFile(URL_A))).toBe("the model");
  const again = await page();
  expect(bytes(await again.modelFile(URL_A))).toBe("the model");
  expect(downloads).toEqual([URL_A]);
  await again.modelFile(URL_B);
  expect(downloads).toEqual([URL_A, URL_B]);
});

it("takes and keeps no other file than the one it knows the sum of", async () => {
  const { modelFile } = await page();
  const SUM = "c4928cfae5dbb2ff1ac60d7e33a0ac0e7bd4b41ca4ebfa2ea8c3a5b0d9a4a1e2";
  await expect(modelFile(URL_A, SUM)).rejects.toThrow("is another one");
  await settle();
  expect(kept.size).toBe(0);
  const sum = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("the model"))).toString("hex");
  expect(bytes(await modelFile(URL_A, sum))).toBe("the model");
  await isKept(1);
  expect(downloads).toHaveLength(2);
});

it("downloads it again when what was kept isn't the same any more", async () => {
  const { modelFile } = await page();
  await modelFile(URL_A);
  await isKept(1);
  const copy = kept.get(at(URL_A))!;
  copy.bytes = new TextEncoder().encode("the m\0del").buffer;
  // Just after it was stored the page can still have the download itself.
  await vi.waitFor(
    async () => {
      expect(bytes(await modelFile(URL_A))).toBe("the model");
      expect(downloads).toHaveLength(2);
    },
    { interval: 5 },
  );
  await vi.waitFor(() => expect(kept.get(at(URL_A))).not.toBe(copy), { interval: 5 });
  expect(bytes(await modelFile(URL_A))).toBe("the model");
  expect(downloads).toHaveLength(2);
});

it.each([
  ["has no storage", () => vi.stubGlobal("caches", undefined)],
  ["has no room", () => void (storage.put = () => Promise.reject(new DOMException("full", "QuotaExceededError")))],
  ["refuses it", () => void (storage.open = () => Promise.reject(new DOMException("no", "SecurityError")))],
])("still downloads it once per page when the browser %s", async (_, breaks) => {
  breaks();
  const { modelFile } = await page();
  for (let i = 0; i < 5; i++) {
    expect(bytes(await modelFile(URL_A))).toBe("the model");
    await settle();
  }
  expect(downloads).toHaveLength(1);
});

it("doesn't wait for a storage that never answers", async () => {
  vi.useFakeTimers();
  storage.open = () => new Promise(() => undefined);
  const { modelFile } = await page();
  const file = modelFile(URL_A);
  await vi.advanceTimersByTimeAsync(19_999);
  expect(downloads).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(bytes(await file)).toBe("the model");
  // Nor for one that hangs only when it reads.
  delete storage.open;
  storage.match = () => new Promise(() => undefined);
  const other = modelFile(URL_B);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(bytes(await other)).toBe("the model");
});

it("keeps nothing that isn't the model, and asks again the next time", async () => {
  const { modelFile, NoSuchModel } = await page();
  answer = () => new Response("", { status: 404 });
  await expect(modelFile(URL_A)).rejects.toBeInstanceOf(NoSuchModel);
  answer = () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } });
  await expect(modelFile(URL_A)).rejects.toBeInstanceOf(NoSuchModel);
  answer = () => new Response("", { status: 502 });
  await expect(modelFile(URL_A)).rejects.toThrow("HTTP 502");
  // Half a file.
  answer = () =>
    Object.assign(new Response("x"), { arrayBuffer: () => Promise.reject(new TypeError("network error")) });
  await expect(modelFile(URL_A)).rejects.toThrow("network error");
  await settle();
  expect(kept.size).toBe(0);
  answer = () => new Response("the model");
  expect(bytes(await modelFile(URL_A))).toBe("the model");
  expect(downloads).toHaveLength(5);
});

it("downloads it once more when it couldn't be started, and not again and again", async () => {
  const { modelFile, doubtModel } = await page();
  for (let i = 0; i < 6; i++) {
    await modelFile(URL_A);
    await isKept(1);
    await doubtModel(URL_A);
  }
  expect(downloads).toHaveLength(2);
  // Also when it is only in this page.
  vi.stubGlobal("caches", undefined);
  await modelFile(URL_B);
  await doubtModel(URL_B);
  await modelFile(URL_B);
  await doubtModel(URL_B);
  await modelFile(URL_B);
  expect(downloads.filter((url) => url === URL_B)).toHaveLength(2);
});

it("knows the newest other model that counts, for when the usual one can't be downloaded", async () => {
  const { modelBefore, modelFile } = await page();
  const usual = "/models/knurl-darts-0.5.0.onnx";
  expect(await modelBefore(usual)).toBeNull();
  const darts = ["0.5.0", "0.4.0", "0.0.59"].map((version) => `/models/knurl-darts-${version}.onnx`);
  for (const url of [...darts, "/models/knurl-check-20-0.1.0.onnx"]) await modelFile(url);
  await isKept(4);
  expect(await modelBefore(usual)).toBe("/models/knurl-darts-0.4.0.onnx");
  vi.stubGlobal("caches", undefined);
  expect(await modelBefore(usual)).toBeNull();
});

it("frees what earlier versions left", async () => {
  const { keepOnly, modelFile } = await page();
  for (const url of [URL_A, URL_B, "/models/old-0.9.0.onnx"]) await modelFile(url);
  await isKept(3);
  await keepOnly([URL_A, URL_B]);
  expect([...kept.keys()].sort()).toEqual([at(URL_A), at(URL_B)]);
});
