import { applyHomography, BOARD, type Homography, type Point } from "@knurl/detector-onnx";
import { BOARD_NUMBERS, polar, sectorAngle } from "@knurl/rules";

const RING_POINTS = 72;
/** Half the angle of a segment: from its middle to the wire beside it. */
const HALF = 180 / BOARD_NUMBERS.length;
/** The piece that is drawn of most wires, in mm from the bull. The real wire stays visible at both ends. */
const SHORT_WIRE = [115, 155] as const;
/** The 20's wires go on to the edge of the board, so that they frame the real number. */
const TWENTY_MM = 225;
/** Where the "20" goes: in the large part of its segment, just inside the real number. */
const LABEL_MM = 134;
/** Closer to its middle than this, in pixels on the screen, the ring around a dart covers it. */
const LABEL_ROOM_PX = 16;

const at = ({ x, y }: Point) => `${x.toFixed(3)} ${y.toFixed(3)}`;

/**
 * The rings and wires as SVG paths, with the homography from the board in mm to the drawing. The wires beside the 20
 * are on their own: when the model has the board turned by a segment, they are the only lines that look wrong. In a
 * game only those and the large rings, because the picture is small then; the label goes too.
 */
export function boardLines(h: Homography, playing: boolean): { path: string; twenty: string; label: Point | null } {
  const point = (deg: number, r: number) => applyHomography(h, polar(deg, r));
  const ring = (r: number) =>
    `M${Array.from({ length: RING_POINTS }, (_, i) => at(point((i * 360) / RING_POINTS, r))).join("L")}Z`;
  const wire = (deg: number, from: number, to: number) => `M${at(point(deg, from))}L${at(point(deg, to))}`;

  const rings = [BOARD.doubleOuter, BOARD.trebleOuter, ...(playing ? [] : [BOARD.outerBull])];
  const middle = sectorAngle(20);
  const others = playing ? [] : BOARD_NUMBERS.map((n) => sectorAngle(n) + HALF).slice(1, -1);
  return {
    path: [...rings.map(ring), ...others.map((deg) => wire(deg, ...SHORT_WIRE))].join(""),
    twenty: [middle - HALF, middle + HALF].map((deg) => wire(deg, BOARD.outerBull, TWENTY_MM)).join(""),
    label: playing ? null : point(middle, LABEL_MM),
  };
}

/** Whether the label can be read. Points in hundredths of a picture that is `width` pixels wide on the screen. */
export const hasRoom = (label: Point, darts: readonly Point[], width: number): boolean =>
  darts.every((d) => (Math.hypot(d.x - label.x, d.y - label.y) * width) / 100 >= LABEL_ROOM_PX);
