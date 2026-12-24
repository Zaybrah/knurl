import manifest from "@knurl/detector-onnx/model.json";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dropOldModels, MODEL_URL } from "./cameraModel";

const OLD = "/models/knurl-darts-0.1.0.onnx";
/** What the browser's cache has, and what the server has. */
let cached: Set<string>;
let served: Set<string>;
let asked: string[];
beforeEach(() => {
  [cached, served, asked] = [new Set([OLD, MODEL_URL]), new Set([MODEL_URL]), []];
  vi.stubGlobal("fetch", (url: string, { cache, method = "GET" }: RequestInit) => {
    asked.push(`${method} ${cache} ${url}`);
    const there = served.has(url);
    if (cache === "reload" && !there) cached.delete(url);
    return Promise.resolve(new Response(null, { status: there ? 200 : 404 }));
  });
});
afterEach(() => void vi.unstubAllGlobals());

it("drops the model before this one from the browser's cache, and only that", async () => {
  await dropOldModels();
  expect([...cached]).toEqual([MODEL_URL]);
  expect(MODEL_URL).toBe(`/models/${manifest.file}`);
});

it("doesn't download it again from a server that still has it", async () => {
  served.add(OLD);
  await dropOldModels();
  expect(asked).toEqual([`HEAD no-store ${OLD}`]);
});

it("leaves it at that without a connection", async () => {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  await expect(dropOldModels()).resolves.toBeUndefined();
});
