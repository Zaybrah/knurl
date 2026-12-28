import { ModelFailed } from "@knurl/detector-onnx";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Looks } from "./looks";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const fails = () => Promise.reject(new ModelFailed("memory access out of bounds"));
const works = () => Promise.resolve("seen");
const never = () => new Promise<string>(() => undefined);
const goesOn = () => false;

function start(loadAnew = () => Promise.resolve()) {
  const loads: string[] = [];
  const looks = new Looks((why) => (loads.push(why), loadAnew()));
  const take = (look: () => Promise<string>, stopped = goesOn) =>
    looks.take(look, stopped).catch((e: Error) => `failed: ${e.message}`);
  return { loads, take };
}

it("loads everything anew after three looks in a row that failed, and only once", async () => {
  const { loads, take } = start();
  expect(await take(fails)).toBe("failed: memory access out of bounds");
  await take(fails);
  expect(loads).toEqual([]);
  await take(fails);
  expect(loads).toEqual(["3 looks in a row failed"]);
  expect(await take(works)).toBe("seen");
  for (let i = 0; i < 20; i++) await take(fails);
  expect(loads).toHaveLength(1);
});

it("doesn't for looks that failed now and then, or because of something else than the model", async () => {
  const { loads, take } = start();
  for (const look of [fails, fails, works, fails, fails, works]) await take(look);
  for (let i = 0; i < 5; i++) await take(() => Promise.reject(new Error("2D canvas not available")));
  expect(loads).toEqual([]);
});

it("does when a look doesn't end, but not for a phone that slept meanwhile", async () => {
  const { loads, take } = start();
  const slow = take(() => new Promise((resolve) => setTimeout(() => resolve("late"), 29_500)));
  await vi.advanceTimersByTimeAsync(29_500);
  expect([await slow, loads]).toEqual(["late", []]);
  // The clock jumps, and the timer of the page only comes once for that.
  const slept = take(() => new Promise((resolve) => setTimeout(() => resolve("awake"), 5000)));
  await vi.advanceTimersByTimeAsync(2000);
  vi.setSystemTime(Date.now() + 3_600_000);
  await vi.advanceTimersByTimeAsync(3000);
  expect([await slept, loads]).toEqual(["awake", []]);
  const hangs = take(never);
  await vi.advanceTimersByTimeAsync(30_000);
  expect([await hangs, loads]).toEqual(["failed: the model doesn't answer", ["a look didn't end"]]);
  expect(vi.getTimerCount()).toBe(0);
});

it("does nothing for a camera that stopped, and still can for the next one", async () => {
  const { loads, take } = start();
  for (let i = 0; i < 5; i++) await take(fails, () => true);
  const hangs = take(never, () => true);
  await vi.advanceTimersByTimeAsync(30_000);
  await hangs;
  expect(loads).toEqual([]);
  for (let i = 0; i < 3; i++) await take(fails);
  expect(loads).toHaveLength(1);
});

it("waits until everything is there before it says that the look failed", async () => {
  let there!: () => void;
  const { take } = start(() => new Promise<void>((resolve) => (there = resolve)));
  for (let i = 0; i < 2; i++) await take(fails);
  const third = take(fails);
  const done = vi.fn();
  void third.then(done);
  await vi.advanceTimersByTimeAsync(5000);
  expect(done).not.toHaveBeenCalled();
  there();
  expect(await third).toBe("failed: memory access out of bounds");
});
