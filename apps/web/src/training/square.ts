import {
  applyHomography,
  BOARD,
  CALIBRATION_MM,
  centreSquare,
  homography,
  type Crop,
  type Point,
} from "@knurl/detector-onnx";
import { TRAINING_PICTURE_SIDE } from "@knurl/protocol/training";
import { polar } from "@knurl/rules";
import type { FrameSize } from "../cameraPicture";

/** The double ring's longest side as a part of the picture: some wall around it, and room for darts outside it. */
const RING_IN_PICTURE = 0.58;

/**
 * The part of the frame around a board. `ring`: the double ring's longest side as a part of it. It stays inside the frame, so at an edge the
 * board isn't in its middle.
 */
export function boardSquare(calibration: Point[], frame: FrameSize, ringPart = RING_IN_PICTURE): Crop | null {
  const h = homography(CALIBRATION_MM, calibration);
  if (!h) return null;
  const ring = Array.from({ length: 36 }, (_, i) => applyHomography(h, polar(i * 10, BOARD.doubleOuter)));
  const side = (values: number[]) => ({ from: Math.min(...values), to: Math.max(...values) });
  const [x, y] = [side(ring.map((p) => p.x)), side(ring.map((p) => p.y))];
  const size = Math.min(Math.max(x.to - x.from, y.to - y.from) / ringPart, frame.width, frame.height);
  if (!(size >= 1)) return null;
  const start = ({ from, to }: { from: number; to: number }, length: number) =>
    Math.min(Math.max((from + to - size) / 2, 0), length - size);
  return { x: start(x, frame.width), y: start(y, frame.height), size };
}

/** The whole middle of the frame, for when the board isn't found. */
export const wholeSquare = (frame: FrameSize): Crop => centreSquare(frame.width, frame.height);

/** The camera's own pixels, or fewer when there are too many. Never more. */
export const pictureSide = (square: Crop): number => Math.min(TRAINING_PICTURE_SIDE, Math.floor(square.size));

/** Where a point of the frame is in the picture, in the picture's own pixels. */
export function toPicture<P extends Point>(p: P, square: Crop): P {
  const scale = pictureSide(square) / square.size;
  const round = (n: number) => Math.round(n * 10) / 10;
  return { ...p, x: round((p.x - square.x) * scale), y: round((p.y - square.y) * scale) };
}
