import type * as Onnx from "@knurl/detector-onnx";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as Runtime from "./onnxRuntime";
import type * as Note from "./openNote";

/** Which files the camera tried to start, and which it threw away. */
let started: string[];
let doubted: string[];
/** Whether all files of ONNX Runtime are there. */
let isWhole: boolean;
let kept: Map<string, string>;
let filesThere: boolean;
/** Whether the usual model can be downloaded, and the one before it that the phone has. */
let usualThere: boolean;
let before: string | null;
const TRIAL = { file: "knurl-darts-0.0.59.onnx", url: "/models/knurl-darts-0.0.59.onnx", sha256: "0" };
beforeEach(() => {
  [started, doubted, isWhole, filesThere] = [[], [], true, true];
  [usualThere, before] = [true, null];
  kept = new Map([["knurl.training", JSON.stringify({ id: 1, key: "k", saving: true, link: true })]]);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
  vi.stubGlobal("location", { href: "https://knurl.test/r/ABC/camera", search: "" });
  vi.resetModules();
  vi.doMock("@knurl/detector-onnx", async (real) => ({
    ...(await real<typeof Onnx>()),
    Detector: {
      create: ({ model }: { model: string }) => (started.push(model), Promise.reject(new Error("it doesn't start"))),
    },
    isBroken: () => false,
  }));
  vi.doMock("./onnxRuntime", async (real) => ({
    ...(await real<typeof Runtime>()),
    loadRuntime: () => Promise.resolve({}),
    canLoad: () => Promise.resolve(isWhole),
    startAny: (start: (anew: boolean) => Promise<unknown>) => start(false),
  }));
  vi.doMock("./trialModel", () => ({ TRIAL }));
  vi.doMock("./modelFiles", () => ({
    modelFile: (url: string) =>
      (url === TRIAL.url ? filesThere : url === before || usualThere)
        ? Promise.resolve(url)
        : Promise.reject(new Error("404")),
    modelBefore: () => Promise.resolve(before),
    doubtModel: (url: string) => (doubted.push(url), Promise.resolve()),
    keepOnly: () => Promise.resolve(),
  }));
  vi.doMock("./newVersion", () => ({ newVersionFirst: () => Promise.resolve() }));
  vi.doMock("./openNote", async (real) => ({ ...(await real<typeof Note>()), lastPageKnown: () => Promise.resolve() }));
  vi.doMock("./errors", () => ({ reportError: () => undefined }));
});
afterEach(() => {
  for (const name of [
    "@knurl/detector-onnx",
    "./onnxRuntime",
    "./modelFiles",
    "./trialModel",
    "./newVersion",
    "./openNote",
    "./errors",
  ])
    vi.doUnmock(name);
  vi.unstubAllGlobals();
});

/** A page on which the trial was said yes to, and whose camera starts. Nothing starts here, so it always fails in the end. */
async function start({ tries = true, why = "it doesn't start" } = {}) {
  const which = await import("./whichModel");
  if (tries) which.startTrial();
  const { cameraModelDetector } = await import("./cameraModel");
  const model = cameraModelDetector(...([() => undefined, () => undefined, () => undefined] as const));
  const ctx = { emit: () => undefined, signal: new AbortController().signal } as unknown as Parameters<
    typeof model.start
  >[0];
  await expect(model.start(ctx)).rejects.toThrow(why);
  return which;
}

it("uses the usual model when the trial doesn't start, and remembers that", async () => {
  const { currentTrial, nextTrial, USUAL } = await start();
  expect(started).toEqual([TRIAL.url, USUAL.url]);
  expect([currentTrial()?.failed, nextTrial()?.failed]).toEqual(["start", "start"]);
});

it("doesn't blame the trial while ONNX Runtime isn't there as a whole, and keeps its file", async () => {
  isWhole = false;
  const { currentTrial, nextTrial } = await start();
  expect(started).toEqual([TRIAL.url]);
  expect([currentTrial()?.failed, nextTrial()?.failed]).toEqual([undefined, undefined]);
  expect(nextTrial()).not.toBeNull();
  expect(doubted).toEqual([]);
});

it("tries it again the next time when only its file couldn't be downloaded", async () => {
  filesThere = false;
  const { currentTrial, nextTrial, USUAL } = await start();
  expect(started).toEqual([USUAL.url]);
  expect([currentTrial()?.failed, nextTrial()?.failed]).toEqual(["download", undefined]);
});

it("goes on with the model before the usual one only when that can't be downloaded, and keeps it", async () => {
  before = "/models/knurl-darts-0.3.0.onnx";
  const { USUAL, currentModel } = await start({ tries: false });
  expect([started, currentModel()]).toEqual([[USUAL.url], USUAL]);
  expect(doubted).toEqual([USUAL.url]);

  vi.resetModules();
  [started, doubted, usualThere] = [[], [], false];
  const page = await start({ tries: false });
  expect([started, page.currentModel().url]).toEqual([[before], before]);
  // It can't be downloaded again.
  expect(doubted).toEqual([]);

  vi.resetModules();
  [started, before] = [[], null];
  await start({ tries: false, why: "404" });
  expect(started).toEqual([]);
});
