import { expect, it } from "vitest";
import { CalmStart } from "./calmStart";

it("is calm 3 seconds after the first look, however many come after that", () => {
  const start = new CalmStart();
  expect(start.isCalm(60_000)).toBe(false);
  for (let at = 60_000; at < 63_000; at += 400) {
    start.looked(at);
    expect(start.isCalm(at)).toBe(false);
  }
  expect([start.isCalm(62_999), start.isCalm(63_000)]).toEqual([false, true]);
  start.looked(90_000);
  expect(start.isCalm(90_000)).toBe(true);
});

it("begins again when ONNX Runtime was loaded anew", () => {
  const start = new CalmStart();
  start.looked(0);
  start.anew();
  expect(start.isCalm(60_000)).toBe(false);
  start.looked(60_000);
  expect([start.isCalm(62_000), start.isCalm(63_000)]).toEqual([false, true]);
});
