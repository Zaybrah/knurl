import { ModelFailed } from "@knurl/detector-onnx";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type Broke, Looks } from "./looks";
import { NoFile } from "./onnxRuntime";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const fails = () => Promise.reject(new ModelFailed("memory access out of bounds"));
const works = () => Promise.resolve("seen");
const never = () => new Promise<string>(() => undefined);

function start(loadAnew = () => Promise.resolve(), broke: Broke = { times: 0, loading: null }) {
  const loads: string[] = [];
  const looks = new Looks((why, onlyProcessor) => {
    loads.push(`${why.message}${onlyProcessor ? ", only the processor" : ""}`);
    return loadAnew();
  }, broke);
  /** `all`: what each look does, one after another. */
  const take = (all: (() => Promise<string>)[], stopped = () => false) => {
    const next = () => all.shift()!();
    return looks.take(next, stopped).catch((e: Error) => `failed: ${e.message}`);
  };
  return { loads, take };
}

it("loads everything anew when a look failed, and looks again: nobody sees that it failed", async () => {
  const { loads, take } = start();
  expect(await take([works])).toBe("seen");
  expect(await take([fails, works])).toBe("seen");
  expect(loads).toEqual(["memory access out of bounds"]);
});

it("goes on with only the processor when it breaks again, and stops after that", async () => {
  const { loads, take } = start();
  await take([fails, works]);
  expect(await take([fails, works])).toBe("seen");
  expect(loads.at(-1)).toBe("memory access out of bounds, only the processor");
  for (let i = 0; i < 5; i++) expect(await take([fails])).toBe("failed: memory access out of bounds");
  expect(loads).toHaveLength(2);
  // Also when all of that is in one look.
  const other = start();
  expect(await other.take([fails, fails, fails])).toBe("failed: memory access out of bounds");
  expect(other.loads).toHaveLength(2);
});

it("counts that for as long as the page is open, also when the camera page is opened again", async () => {
  const broke: Broke = { times: 0, loading: null };
  await start(undefined, broke).take([fails, fails, works]);
  const again = start(undefined, broke);
  expect(await again.take([fails])).toBe("failed: memory access out of bounds");
  expect(again.loads).toEqual([]);
});

it("loads once when the camera stops and starts again meanwhile, also on another page", async () => {
  const broke: Broke = { times: 0, loading: null };
  let there!: () => void;
  const one = start(() => new Promise((resolve) => (there = resolve)), broke);
  let isStopped = false;
  const stops = () => Promise.reject(new Error("stopped"));
  // This one already waited in line, and hears that it broke while the other one is loading.
  let hears!: () => void;
  const waits = () => new Promise<string>((_, no) => (hears = () => no(new ModelFailed("broke before this"))));
  const inLine = one.take([waits, works]);
  const old = one.take([fails, stops], () => isStopped);
  await vi.advanceTimersByTimeAsync(100);
  hears();
  isStopped = true;
  const look = vi.fn(works);
  const next = [one.take([look]), start(undefined, broke).take([look])];
  await vi.advanceTimersByTimeAsync(3000);
  expect([look.mock.calls.length, one.loads.length]).toEqual([0, 1]);
  there();
  expect(await Promise.all([old, inLine, ...next])).toEqual(["failed: stopped", "seen", "seen", "seen"]);
  expect([one.loads.length, broke]).toEqual([1, { times: 1, loading: null }]);
});

it("doesn't for something else than the model", async () => {
  const { loads, take } = start();
  expect(await take([() => Promise.reject(new Error("2D canvas not available"))])).toContain("2D canvas");
  expect(loads).toEqual([]);
});

it("does when a look doesn't end, but not for a phone that slept meanwhile", async () => {
  const { loads, take } = start();
  const after = (ms: number, what: string) => () =>
    new Promise<string>((resolve) => setTimeout(() => resolve(what), ms));
  const slow = take([after(29_500, "late")]);
  await vi.advanceTimersByTimeAsync(29_500);
  expect([await slow, loads]).toEqual(["late", []]);
  // The clock jumps, and the timer of the page only comes once for that.
  const slept = take([after(5000, "awake")]);
  await vi.advanceTimersByTimeAsync(2000);
  vi.setSystemTime(Date.now() + 3_600_000);
  await vi.advanceTimersByTimeAsync(3000);
  expect([await slept, loads]).toEqual(["awake", []]);
  const hangs = take([never, works]);
  await vi.advanceTimersByTimeAsync(30_000);
  expect([await hangs, loads]).toEqual(["seen", ["the model doesn't answer"]]);
  expect(vi.getTimerCount()).toBe(0);
});

it("does nothing for a camera that stopped, and still can for the next one", async () => {
  const { loads, take } = start();
  expect(await take([fails], () => true)).toBe("failed: memory access out of bounds");
  const hangs = take([never], () => true);
  await vi.advanceTimersByTimeAsync(30_000);
  expect([await hangs, loads]).toEqual(["failed: the model doesn't answer", []]);
  expect(await take([fails, works])).toBe("seen");
});

it("tries again every 5 seconds without a connection, and that doesn't count", async () => {
  let isThere = false;
  const { loads, take } = start(() => (isThere ? Promise.resolve() : Promise.reject(new NoFile("Failed to fetch"))));
  for (let s = 0; s < 60; s++) {
    expect(await take([fails])).toBe("failed: memory access out of bounds");
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(loads).toHaveLength(12);
  isThere = true;
  expect(await take([fails, works])).toBe("seen");
  // Still the graphics card.
  expect(loads.at(-1)).toBe("memory access out of bounds");
  expect(await take([fails, works])).toBe("seen");
  expect(loads.at(-1)).toContain("only the processor");
});

it("says that the look failed when it can't be started, and tries once more with the next look", async () => {
  const { loads, take } = start(() => Promise.reject(new Error("out of memory")));
  for (let i = 0; i < 4; i++) expect(await take([fails])).toBe("failed: memory access out of bounds");
  expect(loads).toHaveLength(2);
});
