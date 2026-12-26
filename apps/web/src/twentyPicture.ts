import { applyHomography, CALIBRATION_MM, homography, type Point } from "@knurl/detector-onnx";
import { polar } from "@knurl/rules";
import { boardLines } from "./boardLines";
import type { FrameSize } from "./cameraPicture";

/** The part of the board's edge that people see, in mm: its width, and how far its middle is from the bull. */
export const PART_MM = { width: 187, height: (187 * 5) / 12, middle: 195 };
/** What has to be in the picture to read the number, in mm from the middle of that part. */
const NUMBER_MM = { x: 26, y: 22 };
/** The long lines beside the number, from the bull. */
const LINE_MM = [150, 240] as const;
const HALF = 9;

/** The matrix for a canvas (a, b, c, d, e, f), from the camera's picture to the drawing. */
export type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number];

/**
 * How to draw the part of the camera's picture around the number that the model takes for the 20, `width` pixels wide,
 * with that part of the board at the top and as if seen from the front. Null when the number isn't in the picture.
 */
export function twentyPart(points: Point[], frame: FrameSize, width: number): Matrix | null {
  const h = homography(CALIBRATION_MM, points);
  if (!h) return null;
  const at = (x: number, y: number) => applyHomography(h, { x, y: y - PART_MM.middle });
  const { x, y } = NUMBER_MM;
  const inside = [at(-x, -y), at(x, -y), at(-x, y), at(x, y)].every(
    (p) => p.x >= 0 && p.y >= 0 && p.x <= frame.width && p.y <= frame.height,
  );
  if (!inside) return null;
  // Close to the number the picture of the board is flat enough: pixels for one mm to the right, and one mm down.
  const [middle, left, right, up, down] = [at(0, 0), at(-x, 0), at(x, 0), at(0, -y), at(0, y)];
  const [ax, ay] = [(right.x - left.x) / (2 * x), (right.y - left.y) / (2 * x)];
  const [bx, by] = [(down.x - up.x) / (2 * y), (down.y - up.y) / (2 * y)];
  const area = ax * by - ay * bx;
  if (!(area > 0)) return null;
  const s = width / PART_MM.width / area;
  const [a, b, c, d] = [by * s, -ay * s, -bx * s, ax * s];
  const [toX, toY] = [width / 2, (width * PART_MM.height) / PART_MM.width / 2];
  return [a, b, c, d, toX - a * middle.x - c * middle.y, toY - b * middle.x - d * middle.y];
}

/**
 * The camera's picture as it is, over its whole width and in the same shape as that part, with the middle of the board
 * halfway down. So people see what hangs beside this board, or who stands there. `view` and `lines`: the two long lines on
 * it, as an SVG in the pixels of the camera's picture.
 */
export function wholeWidth(
  points: Point[],
  frame: FrameSize,
  width: number,
): { matrix: Matrix; view: string; lines: string } | null {
  const h = homography(CALIBRATION_MM, points);
  if (!h) return null;
  const height = (frame.width * PART_MM.height) / PART_MM.width;
  const top = applyHomography(h, { x: 0, y: 0 }).y - height / 2;
  const s = width / frame.width;
  return {
    matrix: [s, 0, 0, s, 0, -top * s],
    view: `0 ${top.toFixed(1)} ${frame.width} ${height.toFixed(1)}`,
    lines: boardLines(h, true).twenty,
  };
}

/** The two long lines, in mm from the top left of the part. */
export const twentyLines = [-HALF, HALF]
  .map((deg) => {
    const [from, to] = LINE_MM.map((r) => polar(deg, r)) as [Point, Point];
    const place = ({ x, y }: Point) =>
      `${(x + PART_MM.width / 2).toFixed(2)} ${(y + PART_MM.middle + PART_MM.height / 2).toFixed(2)}`;
    return `M${place(from)}L${place(to)}`;
  })
  .join("");
