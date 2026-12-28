/** Where things are in a photo and on the drawn board. */
import { applyHomography, BOARD, CALIBRATION_MM, homography, type Point } from "@knurl/detector-onnx";
import { polar, segmentCenter } from "@knurl/rules";
import type { Tip } from "./format";
import { SAME_DART_MM } from "./judge";
import type { SavedTurn } from "./result";

/** A square part of a photo, in its pixels. */
export interface Crop {
  x: number;
  y: number;
  size: number;
}

/** The board's double ring takes this much of the photo when it is cropped: a fifth of room around it. */
const ROOM = 1.2;
const CLOSE_MM = 60;
const RINGS = [
  BOARD.innerBull,
  BOARD.outerBull,
  BOARD.trebleOuter - BOARD.ringWidth,
  BOARD.trebleOuter,
  BOARD.doubleOuter - BOARD.ringWidth,
  BOARD.doubleOuter,
];

/** The real board, or else the one that a model found. Null when nobody knows where it is. */
export function boardIn(turns: SavedTurn[]): Point[] | null {
  return turns[0]?.board ?? turns[guessedBy(turns) ?? -1]?.seen.calibration ?? null;
}

/** Which model's wires are taken for the board, because nobody marked it. Null when somebody did, or no model found it. */
export function guessedBy(turns: SavedTurn[]): number | null {
  const by = turns[0]?.board ? -1 : turns.findIndex((t) => t.seen.boardFound);
  return by < 0 ? null : by;
}

const toPhoto = (board: Point[]) => {
  const h = homography(CALIBRATION_MM, board);
  return h && ((mm: Point) => applyHomography(h, mm));
};

const circle = (r: number, points = 180) => Array.from({ length: points }, (_, i) => polar((360 / points) * i, r));

export function boardCrop(turns: SavedTurn[]): Crop | null {
  const board = boardIn(turns);
  const at = board && toPhoto(board);
  if (!at) return null;
  const ring = circle(BOARD.doubleOuter).map(at);
  const [x, y] = [ring.map((p) => p.x), ring.map((p) => p.y)];
  const middle = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2;
  const span = (v: number[]) => Math.max(...v) - Math.min(...v);
  const size = ROOM * Math.max(span(x), span(y));
  return { x: middle(x) - size / 2, y: middle(y) - size / 2, size };
}

/** What is within 30 mm of a place in the photo, on the board as it lies there. */
export function closeUp(turns: SavedTurn[], place: Point): Crop | null {
  const board = boardIn(turns);
  const at = board && toPhoto(board);
  const back = board && homography(board, CALIBRATION_MM);
  if (!at || !back) return null;
  const middle = applyHomography(back, place);
  const edge = circle(CLOSE_MM / 2, 8).map((p) => at({ x: middle.x + p.x, y: middle.y + p.y }));
  const size = 2 * Math.max(...edge.map((p) => Math.max(Math.abs(p.x - place.x), Math.abs(p.y - place.y))));
  return { x: place.x - size / 2, y: place.y - size / 2, size };
}

export const isInside = ({ x, y, size }: Crop, p: Point): boolean =>
  p.x >= x && p.y >= y && p.x <= x + size && p.y <= y + size;

/** The wires as lines in the photo, for four calibration points. */
export function wiresOf(calibration: Point[]): Point[][] {
  const at = toPhoto(calibration);
  if (!at) return [];
  const rings = RINGS.map((r) => {
    const points = circle(r).map(at);
    return [...points, points[0]!];
  });
  const spokes = Array.from({ length: 20 }, (_, i) =>
    [BOARD.outerBull, BOARD.doubleOuter].map((r) => at(polar(18 * i + 9, r))),
  );
  return [...rings, ...spokes];
}

/** One line in the table of a turn. `extra`: which tip of each model it is, or null when that model didn't see it. */
export type Row = { dart: number } | { extra: (number | null)[] };

/** The thrown darts, and then those that aren't there. What both models see in one place is one line. */
export function rowsOf(turns: SavedTurn[]): Row[] {
  const rows: Row[] = turns[0]!.darts.map((_, dart) => ({ dart }));
  const left = turns.map((t) => [...t.extra]);
  turns.forEach((turn, m) => {
    for (const tip of left[m]!) {
      const at = turn.seen.tips[tip]!;
      const other = m === 0 ? left[1]?.findIndex((o) => apart(turns[1]!.seen.tips[o]!, at) <= SAME_DART_MM) : undefined;
      const same = other !== undefined && other >= 0 ? left[1]!.splice(other, 1)[0]! : null;
      rows.push({ extra: turns.map((_, i) => (i === m ? tip : i > m ? same : null)) });
    }
  });
  return rows;
}

const apart = (a: Tip, b: Tip) => Math.hypot(a.boardX - b.boardX, a.boardY - b.boardY);

export const isWrong = (turns: SavedTurn[], row: Row): boolean =>
  "extra" in row || turns.some((t) => t.darts[row.dart]!.cause !== null);

/** A sign in the photo or on the board. `who`: what was thrown, the first model or the second. */
export interface Mark {
  who: "thrown" | 0 | 1;
  row: number;
  /** In pixels of the photo. Null when only the segment is known. */
  photo: Point | null;
  /** In mm on the board. For a model: where it thinks that it is. */
  board: Point;
  /** Right, so it doesn't ask for attention. */
  quiet: boolean;
  dashed: boolean;
}

export function marksOf(turns: SavedTurn[], rows: Row[]): Mark[] {
  const board = boardIn(turns);
  const at = board && toPhoto(board);
  const back = board && homography(board, CALIBRATION_MM);
  const marks: Mark[] = [];
  const thrown: Mark[] = [];
  rows.forEach((row, r) => {
    if ("dart" in row) {
      const { place, segment } = turns[0]!.darts[row.dart]!.thrown;
      const photo = "px" in place ? place.px : at && at(place.mm);
      const mm = "mm" in place ? place.mm : back && applyHomography(back, place.px);
      const quiet = !isWrong(turns, row);
      thrown.push({ who: "thrown", row: r, photo, board: mm ?? segmentCenter(segment), quiet, dashed: !mm });
    }
    turns.forEach((turn, m) => {
      const dart = "dart" in row ? turn.darts[row.dart]! : null;
      const index = "extra" in row ? row.extra[m] : (dart!.saw ?? dart!.uncounted)?.tip;
      const tip = index === null || index === undefined ? null : turn.seen.tips[index]!;
      if (!tip) return;
      marks.push({
        ...{ who: m as 0 | 1, row: r, photo: { x: tip.x, y: tip.y }, board: { x: tip.boardX, y: tip.boardY } },
        ...{ quiet: dart?.cause === null, dashed: dart !== null && dart.saw === null },
      });
    });
  });
  // On top: it is the smallest sign, and has the number.
  return [...marks, ...thrown];
}
