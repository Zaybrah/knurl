import { describe, expect, it } from "vitest";
import { ALL_SEGMENTS, isSegment, parseSegment, segmentValue, isDouble, multiplier, baseNumber } from "./index";

describe("segments", () => {
  it("has 63 segments with the right values", () => {
    expect(ALL_SEGMENTS).toHaveLength(63);
    expect(segmentValue("T20")).toBe(60);
    expect(segmentValue("D16")).toBe(32);
    expect(segmentValue("S5")).toBe(5);
    expect(segmentValue("SB")).toBe(25);
    expect(segmentValue("DB")).toBe(50);
    expect(segmentValue("MISS")).toBe(0);
  });

  it("knows doubles, multipliers and numbers", () => {
    expect(isDouble("DB")).toBe(true);
    expect(isDouble("SB")).toBe(false);
    expect(multiplier("T7")).toBe(3);
    expect(baseNumber("DB")).toBe(25);
    expect(baseNumber("MISS")).toBe(0);
  });

  it.each(["S0", "S21", "T25", "D25", "TB", "X", "", "s20", "20", "D 20"])("rejects %j", (v) => {
    expect(isSegment(v)).toBe(false);
  });

  it("parses case-insensitively and rejects junk", () => {
    expect(parseSegment(" t20 ")).toBe("T20");
    expect(parseSegment("db")).toBe("DB");
    expect(() => parseSegment("T21")).toThrow();
  });
});
