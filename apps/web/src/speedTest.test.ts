import { expect, it, vi } from "vitest";
import {
  begin,
  busy,
  done,
  inTime,
  kept,
  measure,
  megabytesFor,
  NETWORKS,
  reportOf,
  resume,
  slowerAtEnd,
  stepName,
  timesOf,
  type Device,
  type Result,
  type SpeedState,
} from "./speedTest";

const IPHONE: Device = { name: "iPhone · Safari 27.1", webgpu: true, half: true, chip: "apple", build: "jspi" };
const ok = (middle: number): Result => ({ is: "ok", middle, slow: middle + 9.6, looks: 50, start: 1234 });

it("goes from small to large, in half precision first, and ends with the first one again", () => {
  const s = begin(IPHONE, 0);
  expect(s.steps.map((_, i) => stepName(s, i))).toEqual([
    ...["Now, half", "Now, full", "B2, half", "B2, full", "Large, half", "Large, full"],
    "Now, half, again",
  ]);
  expect(new Set(NETWORKS.map((n) => n.file)).size).toBe(6);
  // The server only takes files with such a name from its folder for trials.
  for (const { file } of NETWORKS) expect(file).toMatch(/^knurl-darts-0\.0\.\d{1,3}\.onnx$/);
  expect(megabytesFor(IPHONE)).toBe(212);
  const without = begin({ ...IPHONE, half: false }, 0);
  expect(without.steps.map((_, i) => stepName(without, i))).toEqual([
    ...["Now, full", "B2, full", "Large, full"],
    "Now, full, again",
  ]);
  expect(megabytesFor({ half: false })).toBe(149);
});

it("measures the small one on one, two and four cores when the address asks for that", () => {
  const s = { ...begin({ ...IPHONE, list: "cores", cores: 6 }, 0), results: [ok(1000), ok(600), ok(350), ok(1010)] };
  expect(s.steps.map((_, i) => stepName(s, i))).toEqual(["1 core", "2 cores", "4 cores", "1 core, again"]);
  expect(megabytesFor(s.device)).toBe(48);
  const [, , about, , two] = reportOf(s).split("\n");
  expect(about).toBe("WebGPU: yes (apple) · half precision: yes · ONNX Runtime: jspi · cores: 6");
  expect(two).toMatch(/^2 cores: 600 ms/);
});

it("measures only the one of now and B2 when the address asks for that", () => {
  const s = begin({ ...IPHONE, list: "b2" }, 0);
  expect(s.steps.map((_, i) => stepName(s, i))).toEqual([
    "Now, half",
    "Now, full",
    "B2, half",
    "B2, full",
    "Now, half, again",
  ]);
  expect(megabytesFor(s.device)).toBe(68);
  expect(megabytesFor({ half: false, list: "b2" })).toBe(53);
});

it("still shows what a device measured with the one that is gone", () => {
  const steps = ["902", "904", "906", "902"].map((n) => `knurl-darts-0.0.${n}.onnx`);
  const old = { ...begin(IPHONE, 0), steps, results: [ok(1006), ok(10_438), ok(9966), ok(1006)], isOn: false };
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(old) });
  expect(reportOf(kept()!)).toContain("\nMiddle, full: 10438 ms");
  vi.unstubAllGlobals();
});

it("goes on with the next one after a load, and skips the one in which the page was closed", () => {
  let s = begin(IPHONE, 0);
  s = done(busy(s, 1000), ok(40), 9000);
  expect([resume(s, 10_000).isOn, resume(s, 10_000).results]).toEqual([true, [ok(40)]]);
  // Each time once, so it can't go round in a circle.
  for (let i = 1; i < 7; i++) {
    s = resume(busy(s, 10_000 * i), 10_000 * i + 500);
    expect([s.results.length, s.results.at(-1), s.isBusy]).toEqual([i + 1, { is: "closed" }, false]);
  }
  expect(s.isOn).toBe(false);
  // Somebody who opens it much later isn't waiting for it: it starts nothing by itself.
  const later = resume(busy(begin(IPHONE, 0), 0), 3_600_000);
  expect([later.isOn, later.results]).toEqual([false, [{ is: "closed" }]]);
});

it("takes the middle time, and the slowest 1 in 10", () => {
  const all = Array.from({ length: 50 }, (_, i) => 100 - i);
  expect(timesOf(all)).toEqual({ middle: 76, slow: 95 });
  expect(timesOf([7])).toEqual({ middle: 7, slow: 7 });
});

it("says all of it in a few lines, also what didn't work", () => {
  const results: Result[] = [
    ...[ok(38.4), ok(70.2), ok(104), { is: "failed", why: "the file isn't on the server" } as const],
    ...[{ is: "no-answer" } as const, { is: "closed" } as const, ok(48)],
  ];
  const s: SpeedState = { ...begin(IPHONE, Date.UTC(2027, 0, 2, 7, 5)), results, isOn: false };
  expect(reportOf(s).split("\n")).toEqual([
    "Knurl speed test, 2027-01-02 07:05 UTC",
    "iPhone · Safari 27.1",
    "WebGPU: yes (apple) · half precision: yes · ONNX Runtime: jspi",
    "Now, half: 38 ms, slowest 1 in 10: 48 ms (50 looks, start 1.2 s)",
    "Now, full: 70 ms, slowest 1 in 10: 80 ms (50 looks, start 1.2 s)",
    "B2, half: 104 ms, slowest 1 in 10: 114 ms (50 looks, start 1.2 s)",
    "B2, full: didn't work: the file isn't on the server",
    "Large, half: no answer",
    "Large, full: the page was closed",
    "Now, half, again: 48 ms, slowest 1 in 10: 58 ms (50 looks, start 1.2 s)",
  ]);
  expect(slowerAtEnd(s)).toBeCloseTo(0.25);
  expect(slowerAtEnd({ ...s, results: results.slice(0, 6) })).toBeNull();
});

it("asks the browser not to keep a file, and says when it isn't on the server", async () => {
  const asked = vi.fn(() => Promise.resolve(new Response("", { status: 404 })));
  vi.stubGlobal("fetch", asked);
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  for (const { file } of NETWORKS)
    expect(await measure(file, IPHONE, () => undefined)).toEqual({ is: "failed", why: "the file isn't on the server" });
  expect(asked.mock.calls).toEqual(NETWORKS.map(({ file }) => [`/models/${file}`, { cache: "no-store" }]));
  vi.unstubAllGlobals();
});

it("never waits for ever", async () => {
  vi.useFakeTimers();
  const waits = inTime(new Promise(() => undefined), 30_000).catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await waits).toBeInstanceOf(Error);
  expect(await inTime(Promise.resolve(3), 30_000)).toBe(3);
  vi.useRealTimers();
});
