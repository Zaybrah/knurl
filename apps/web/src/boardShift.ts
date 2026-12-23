import { applyHomography, CALIBRATION_MM, homography, type Point } from "@knurl/detector-onnx";

/** How far the board moved, in mm: the largest of the four points. Infinite when they can't be compared. */
export function boardShift(points: readonly Point[], from: Point[]): number {
  const toBoard = homography(from, CALIBRATION_MM);
  if (!toBoard) return Infinity;
  return Math.max(
    ...points.map((p, i) => {
      const { x, y } = applyHomography(toBoard, p);
      return Math.hypot(x - CALIBRATION_MM[i]!.x, y - CALIBRATION_MM[i]!.y);
    }),
  );
}
