import { describe, expect, it } from "vitest";
import { isDouble, isTreble, segmentValue, suggestCheckout, isOneDartFinish } from "./index";

const BOGEY = [159, 162, 163, 165, 166, 168, 169];

describe("checkout suggestions", () => {
  it.each([
    [170, ["T20", "T20", "DB"]],
    [167, ["T20", "T19", "DB"]],
    [100, ["T20", "D20"]],
    [80, ["T20", "D10"]],
    [61, ["T15", "D8"]],
    [60, ["S20", "D20"]],
    [43, ["S3", "D20"]],
    [50, ["DB"]],
    [40, ["D20"]],
    [2, ["D1"]],
  ])("%d -> %j", (rem, route) => {
    expect(suggestCheckout(rem, 3)).toEqual(route);
  });

  it("has no route for bogey numbers, odd 1 or above 170", () => {
    for (const n of [...BOGEY, 1, 171, 180, 0, -4]) expect(suggestCheckout(n, 3)).toBeNull();
  });

  it("finds a valid double-out route for every other score from 2 to 170", () => {
    for (let n = 2; n <= 170; n++) {
      if (BOGEY.includes(n)) continue;
      const route = suggestCheckout(n, 3);
      expect(route, `score ${n}`).not.toBeNull();
      expect(route!.reduce((a, s) => a + segmentValue(s), 0)).toBe(n);
      expect(isDouble(route![route!.length - 1]!)).toBe(true);
    }
  });

  it("respects the darts left", () => {
    expect(suggestCheckout(100, 1)).toBeNull();
    expect(suggestCheckout(100, 2)).toEqual(["T20", "D20"]);
    expect(suggestCheckout(130, 2)).toBeNull();
    expect(suggestCheckout(41, 1)).toBeNull();
  });

  it("supports master and straight out", () => {
    expect(suggestCheckout(60, 1, "master")).toEqual(["T20"]);
    expect(isTreble(suggestCheckout(57, 1, "master")![0]!)).toBe(true);
    expect(suggestCheckout(1, 1, "straight")).toEqual(["S1"]);
    expect(suggestCheckout(20, 3, "straight")).toEqual(["S20"]);
    const straight41 = suggestCheckout(41, 3, "straight")!;
    expect(straight41).toHaveLength(2);
    expect(straight41.reduce((a, s) => a + segmentValue(s), 0)).toBe(41);
    expect(suggestCheckout(180, 3, "master")).toEqual(["T20", "T20", "T20"]);
  });

  it("knows one-dart finishes", () => {
    expect(isOneDartFinish(40, "double")).toBe(true);
    expect(isOneDartFinish(50, "double")).toBe(true);
    expect(isOneDartFinish(41, "double")).toBe(false);
    expect(isOneDartFinish(60, "master")).toBe(true);
    expect(isOneDartFinish(19, "straight")).toBe(true);
  });
});
