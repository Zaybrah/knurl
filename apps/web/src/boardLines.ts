import { applyHomography, BOARD, type Homography, type Point } from "@knurl/detector-onnx";
import { BOARD_NUMBERS, polar, sectorAngle } from "@knurl/rules";

const RING_POINTS = 72;
/** Half the angle of a segment: from its middle to the wire beside it. */
const HALF = 180 / BOARD_NUMBERS.length;
/** The piece that is drawn of most wires, in mm from the bull. The real wire stays visible at both ends. */
const SHORT_WIRE = [115, 155] as const;
/** Where the "20" goes: in the large part of its segment, just inside the real number. */
const LABEL_MM = 134;

const at = ({ x, y }: Point) => `${x.toFixed(3)} ${y.toFixed(3)}`;

/**
 * The rings and wires as an SVG path, with the homography from the board in mm to the drawing. In a game only the
 * large rings and the two wires beside the 20, because the picture is small then; the label goes too.
 */
export function boardLines(h: Homography, playing: boolean): { path: string; twenty: Point | null } {
  const point = (deg: number, r: number) => applyHomography(h, polar(deg, r));
  const ring = (r: number) =>
    `M${Array.from({ length: RING_POINTS }, (_, i) => at(point((i * 360) / RING_POINTS, r))).join("L")}Z`;
  const wire = (deg: number, from: number, to: number) => `M${at(point(deg, from))}L${at(point(deg, to))}`;

  const rings = [BOARD.doubleOuter, BOARD.trebleOuter, ...(playing ? [] : [BOARD.outerBull])];
  const twenty = sectorAngle(20);
  const others = playing ? [] : BOARD_NUMBERS.map((n) => sectorAngle(n) + HALF).slice(1, -1);
  return {
    path: [
      ...rings.map(ring),
      ...[twenty - HALF, twenty + HALF].map((deg) => wire(deg, BOARD.outerBull, BOARD.doubleOuter)),
      ...others.map((deg) => wire(deg, ...SHORT_WIRE)),
    ].join(""),
    twenty: playing ? null : point(twenty, LABEL_MM),
  };
}
