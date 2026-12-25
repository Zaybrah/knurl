import { CALIBRATION_MM } from "@knurl/detector-onnx";
import { expect, it } from "vitest";
import { READ_MS, SeenPlace } from "./seenPlace";
import type { BoardPlace } from "./twenty";

const frame = { width: 1080, height: 1080 };
/** A board in the middle, 2 pixels for each mm, `x` mm to the right and turned by `slant` degrees. */
const board = (x = 0, slant = 0): BoardPlace => {
  const [sin, cos] = [Math.sin((slant * Math.PI) / 180), Math.cos((slant * Math.PI) / 180)];
  const points = CALIBRATION_MM.map((p) => ({
    x: 540 + 2 * (p.x * cos - p.y * sin + x),
    y: 540 + 2 * (p.x * sin + p.y * cos),
  }));
  return { points, frame, slant };
};

it("only takes a press for a number that was there long enough to read", () => {
  const seen = new SeenPlace();
  expect(seen.read(1000)).toBeNull();
  seen.shows(board(), 0);
  expect(seen.read(READ_MS - 1)).toBeNull();
  expect(seen.read(READ_MS)).not.toBeNull();
});

it("starts again when it becomes another number, also just before the press", () => {
  const seen = new SeenPlace();
  seen.shows(board(), 0);
  seen.shows(board(0, 18), 900);
  expect(seen.read(1000)).toBeNull();
  seen.shows(board(0, 18), 900 + READ_MS);
  expect(seen.read(900 + READ_MS)).toEqual(board(0, 18));
  // And back.
  seen.shows(board(), 2000);
  expect(seen.read(2100)).toBeNull();
});

it("doesn't start again for a board that trembles, and gives the last place", () => {
  const seen = new SeenPlace();
  for (let at = 0; at <= READ_MS; at += 100) seen.shows(board((at / 100) % 2 ? 4 : 0), at);
  expect(seen.read(READ_MS)).toEqual(board(4));
});

it("starts again after nobody could see it", () => {
  const seen = new SeenPlace();
  seen.shows(board(), 0);
  seen.shows(null, 1000);
  expect(seen.read(1000)).toBeNull();
  seen.shows(board(), 1100);
  expect(seen.read(1200)).toBeNull();
  expect(seen.read(1100 + READ_MS)).toEqual(board());
});
