import { applyHomography, CALIBRATION_MM, homography } from "@knurl/detector-onnx";
import { useSyncExternalStore } from "react";
import { boardLines, hasRoom } from "../boardLines";
import { inPicture, type FrameSize } from "../cameraPicture";
import type { DrawnBoard } from "../drawnBoard";

/**
 * The board as the model sees it, over the camera's picture: rings, wires, the 20 and the darts it counted.
 * `frame`: the size of the camera's picture now. `width`: of the picture on the page, in pixels. `darts`: false when
 * nobody may see what it counted. `label`: false when the 20 may be another number.
 */
export function BoardLines({
  board,
  frame,
  width,
  playing,
  darts: showDarts,
  label: showLabel,
}: {
  board: DrawnBoard;
  frame: FrameSize;
  width: number;
  playing: boolean;
  darts: boolean;
  label: boolean;
}) {
  const { lines, darts } = useSyncExternalStore(board.subscribe, board.current);
  // From before the phone was turned.
  if (!lines || lines.frame.width !== frame.width || lines.frame.height !== frame.height) return null;
  const corners = lines.points.map((p) => {
    const { x, y } = inPicture(p, frame);
    return { x: 100 * x, y: 100 * y };
  });
  const h = homography(CALIBRATION_MM, corners);
  if (!h) return null;
  const { path, twenty, label } = boardLines(h, playing);
  const tips = showDarts ? darts.map((d) => applyHomography(h, d)) : [];
  const percent = (n: number) => `${n.toFixed(3)}%`;
  return (
    <svg
      key={lines.nth}
      className="camera-lines"
      data-size={playing ? "small" : "large"}
      data-visible={lines.visible}
      data-testid="camera-lines"
      aria-hidden="true"
    >
      {/* Only the lines are in hundredths of the picture. The label and the rings keep their size on the screen. */}
      <svg viewBox="0 0 100 100">
        <path className="camera-lines__edge" d={path} />
        <path className="camera-lines__edge is-twenty" d={twenty} />
        <path className="camera-lines__line" d={path} />
        <path className="camera-lines__line is-twenty" d={twenty} />
      </svg>
      {showLabel && label && hasRoom(label, tips, width) && (
        <text x={percent(label.x)} y={percent(label.y)}>
          20
        </text>
      )}
      {tips.map(({ x, y }, i) => {
        const ring = { cx: percent(x), cy: percent(y), r: playing ? 3 : 5 };
        return (
          <g key={i} className="camera-lines__dart">
            <circle className="camera-lines__edge" {...ring} />
            <circle className="camera-lines__line" {...ring} />
          </g>
        );
      })}
    </svg>
  );
}
