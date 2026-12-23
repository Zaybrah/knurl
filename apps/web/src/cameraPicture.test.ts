import { expect, it } from "vitest";
import { framePlace, inPicture } from "./cameraPicture";

it("puts a point of the frame in the square picture, with the phone upright and on its side", () => {
  const wide = { width: 1920, height: 1080 };
  expect(inPicture({ x: 960, y: 540 }, wide)).toEqual({ x: 0.5, y: 0.5 });
  expect(inPicture({ x: 420, y: 0 }, wide)).toEqual({ x: 0, y: 0 });
  expect(inPicture({ x: 1500, y: 1080 }, wide)).toEqual({ x: 1, y: 1 });
  // Outside the square, but in the frame.
  expect(inPicture({ x: 312, y: 540 }, wide)).toEqual({ x: -0.1, y: 0.5 });
  const tall = { width: 1080, height: 1920 };
  expect(inPicture({ x: 540, y: 960 }, tall)).toEqual({ x: 0.5, y: 0.5 });
  expect(inPicture({ x: 0, y: 420 }, tall)).toEqual({ x: 0, y: 0 });
  expect(inPicture({ x: 540, y: 1608 }, tall)).toEqual({ x: 0.5, y: 1.1 });
});

it("cuts the frame to that square", () => {
  expect(framePlace({ width: 640, height: 480 })).toMatchObject({ top: "0%", height: "100%" });
  const { left, width } = framePlace({ width: 640, height: 480 });
  expect(parseFloat(left)).toBeCloseTo(-16.667, 2);
  expect(parseFloat(width)).toBeCloseTo(133.333, 2);
  expect(framePlace({ width: 500, height: 500 })).toEqual({ left: "0%", top: "0%", width: "100%", height: "100%" });
});
