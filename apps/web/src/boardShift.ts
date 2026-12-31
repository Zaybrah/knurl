import { applyHomography, CALIBRATION_MM, homography, type Point } from "@knurl/detector-onnx";

/** How far each of the four points is from where it was, in mm on the board. Infinite when they can't be compared. */
export function pointShifts(points: readonly Point[], from: Point[]): number[] {
  const toBoard = homography(from, CALIBRATION_MM);
  return points.map((p, i) => {
    if (!toBoard) return Infinity;
    const { x, y } = applyHomography(toBoard, p);
    return Math.hypot(x - CALIBRATION_MM[i]!.x, y - CALIBRATION_MM[i]!.y);
  });
}

/** How far the board moved, in mm: the largest of the four points. */
export const boardShift = (points: readonly Point[], from: Point[]): number => Math.max(...pointShifts(points, from));
