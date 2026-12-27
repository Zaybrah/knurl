import { expect, it } from "vitest";
import { chanceOf, margin } from "./chance";

const percent = (right: number, of: number) => {
  const { from, to } = margin(right, of);
  return [from, to].map((v) => Math.round(1000 * v) / 10);
};

it("gives Wilson's margin", () => {
  expect(percent(11, 14)).toEqual([52.4, 92.4]);
  expect(percent(38, 42)).toEqual([77.9, 96.2]);
  // The normal approximation would say that these are certain.
  expect(percent(0, 10)).toEqual([0, 27.8]);
  expect(percent(10, 10)).toEqual([72.2, 100]);
  for (let of = 1; of <= 100; of++) expect([margin(0, of).from, margin(of, of).to], String(of)).toEqual([0, 1]);
  expect(margin(0, 0)).toEqual({ from: 0, to: 1 });
});

it("says how often it is chance", () => {
  expect(chanceOf(6, 0)).toBeCloseTo(0.03125, 10);
  expect(chanceOf(0, 5)).toBeCloseTo(0.0625, 10);
  // (1 + 11 + 55) / 2^11, on both sides.
  expect(chanceOf(9, 2)).toBeCloseTo(134 / 2048, 10);
  expect(chanceOf(3, 3)).toBe(1);
  expect(chanceOf(0, 0)).toBe(1);
  // 2^1200 is more than a number can hold.
  expect(chanceOf(600, 600)).toBe(1);
  expect(chanceOf(650, 550)).toBeCloseTo(0.0043, 3);
});
