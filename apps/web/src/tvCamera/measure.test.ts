import { expect, it } from "vitest";
import { lowest, measured } from "./measure";

/** Looks this often from one moment to another, in seconds. */
const looks = (perSecond: number, from: number, to: number) =>
  Array.from({ length: Math.round((to - from) * perSecond) }, (_, i) => from * 1000 + (i * 1000) / perSecond);

it("says how often the camera looked, minute by minute, and the lowest five seconds", () => {
  const parts = [
    { video: false, ms: 120_000, looks: looks(8, 0, 120), shownMs: 0 },
    { video: true, ms: 90_000, looks: [...looks(6, 0, 60), ...looks(2, 60, 70), ...looks(4, 70, 90)], shownMs: 81_000 },
  ];
  expect(measured(parts, "Test 1.0").split("\n")).toEqual([
    "Knurl: the camera with and without video",
    "Without video: 8.0 looks a second, lowest 8.0",
    "  each minute: 8.0 8.0",
    "With video: 5.1 looks a second, lowest 2.0, on the TV 90% of the time",
    "  each minute: 6.0 3.3",
    "Browser: Test 1.0",
  ]);
});

it("also counts a camera that stands still, and a part that was cut short", () => {
  expect(lowest({ ms: 20_000, looks: [...looks(5, 0, 8), ...looks(5, 14, 20)] })).toBe(0);
  expect(lowest({ ms: 2000, looks: looks(5, 0, 2) })).toBe(5);
  expect(lowest({ ms: 0, looks: [] })).toBe(0);
  expect(measured([{ video: true, ms: 0, looks: [], shownMs: 0 }], "x")).toContain("0.0 looks a second");
});
