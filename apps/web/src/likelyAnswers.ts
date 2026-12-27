import {
  BOARD,
  BOARD_NUMBERS,
  baseNumber,
  sectorAngle,
  segmentAt,
  segmentCenter,
  type BoardNumber,
  type Dart,
  type Point,
  type Segment,
} from "@knurl/rules";

const MOST = 3;
const { doubleOuter, trebleOuter, ringWidth, outerBull, innerBull } = BOARD;
/** From the bull outwards, where one ring ends and the next begins. */
const EDGES = [innerBull, outerBull, trebleOuter - ringWidth, trebleOuter, doubleOuter - ringWidth, doubleOuter];

/** What it was, when the camera put it on the wrong side of a wire: the segments beside it, the nearest wire first. */
export function likelyAnswers({ segment, x, y }: Dart): Segment[] {
  const seen: Point | null = x !== undefined && y !== undefined && segmentAt(x, y) === segment ? { x, y } : null;
  // Nobody knows on which side of these it was.
  if (!seen && (segment === "MISS" || segment === "SB" || segment === "DB"))
    return segment === "MISS" ? [] : [otherBull(segment)];
  const at = seen ?? segmentCenter(segment);
  const r = Math.hypot(at.x, at.y);
  const beyond = (edge: number, side: 1 | -1) => {
    // Just past that wire, in the same direction. In the middle there is no direction, and only one ring around it.
    const to = edge + side * 0.01;
    return { mm: Math.abs(r - edge), segment: segmentAt(r > 0 ? (at.x / r) * to : 0, r > 0 ? (at.y / r) * to : -to) };
  };
  const sides: { mm: number; segment: Segment }[] = [];
  const ring = EDGES.findIndex((edge) => r <= edge);
  if (ring > 0) sides.push(beyond(EDGES[ring - 1]!, -1));
  if (ring >= 0) sides.push(beyond(EDGES[ring]!, 1));
  else sides.push(beyond(doubleOuter, -1));
  if (ring > 1) {
    const n = baseNumber(segment) as BoardNumber;
    const i = BOARD_NUMBERS.indexOf(n);
    // Clockwise from the middle of its number, in degrees.
    const off = (((Math.atan2(at.x, -at.y) * 180) / Math.PI - sectorAngle(n) + 540) % 360) - 180;
    for (const side of [-1, 1] as const) {
      const beside = BOARD_NUMBERS[(i + side + 20) % 20]!;
      const mm = r * Math.sin(((9 - side * off) * Math.PI) / 180);
      sides.push({ mm, segment: `${segment[0] as "S" | "D" | "T"}${beside}` });
    }
  }
  const answers = sides.sort((a, b) => a.mm - b.mm).map((s) => s.segment);
  return [...new Set(answers)].filter((s) => s !== "MISS").slice(0, MOST);
}

const otherBull = (s: "SB" | "DB"): Segment => (s === "SB" ? "DB" : "SB");
