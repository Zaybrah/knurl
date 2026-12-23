import { centreSquare } from "@knurl/detector-onnx";

interface Point {
  x: number;
  y: number;
}
/** The camera's frame, in its own pixels. */
export interface FrameSize {
  width: number;
  height: number;
}

/**
 * Where a point of the camera's frame is in the square picture on the page, from 0 (left, top) to 1 (right,
 * bottom), so it holds at every size the picture has. The picture is the detector's own square, in which it looks
 * for the board. Once it has found the board it follows it, so a point can be outside: below 0 or above 1.
 */
export function inPicture(p: Point, frame: FrameSize): Point {
  const square = centreSquare(frame.width, frame.height);
  return { x: (p.x - square.x) / square.size, y: (p.y - square.y) / square.size };
}

/** Puts the whole frame behind the picture, so that only the square shows. */
export function framePlace(frame: FrameSize): { left: string; top: string; width: string; height: string } {
  const from = inPicture({ x: 0, y: 0 }, frame);
  const to = inPicture({ x: frame.width, y: frame.height }, frame);
  const percent = (n: number) => `${100 * n}%`;
  return {
    left: percent(from.x),
    top: percent(from.y),
    width: percent(to.x - from.x),
    height: percent(to.y - from.y),
  };
}
