import { applyHomography, CALIBRATION_MM, homography, type Point } from "@knurl/detector-onnx";
import { countedByPage } from "./counted";
import type { Picture, Seen, Thrown, Tip, Turn } from "./format";

/** A dart that the page counted so close to a thrown one is that dart, also when it's in another segment. */
export const SAME_DART_MM = 20;

/**
 * Why a thrown dart isn't right. "no-board": the model found no board. "hidden": a person noted that the tip can't be seen.
 * "missed": the page counted nothing near it. "wrong-segment": it did, in another segment.
 */
export type Cause = "no-board" | "hidden" | "missed" | "wrong-segment";

export interface SawTip {
  /** Which one of the tips that the model saw. */
  tip: number;
  /** How far from the real tip, in mm. */
  off: number;
}

export interface JudgedDart {
  thrown: Thrown;
  /** Null when it's right. */
  cause: Cause | null;
  /** Right without the segments that it can be as well. */
  exact: boolean;
  /** What the page counted for it. */
  saw: SawTip | null;
  /** When it counted nothing: the nearest tip that the model did see there. It was too weak, or the page left it out. */
  uncounted: SawTip | null;
}

export interface JudgedTurn {
  id: string;
  file: string;
  right: boolean;
  darts: JudgedDart[];
  /** Right without the segments that a doubtful dart can be as well. */
  exact: boolean;
  /** Darts that the page counted and nobody threw: which ones of the tips that the model saw. */
  extra: number[];
}

/** The last picture with all darts of the turn in it. Without one, nobody can say whether the model has the turn right. */
export function pictureOf(turn: Turn): Picture | null {
  return turn.pictures.findLast((p) => p.shows === turn.thrown.length) ?? null;
}

export function judge(turn: Turn, picture: Picture, seen: Seen): JudgedTurn {
  const counted = countedByPage(seen);
  const away = seen.boardFound ? distances(picture, seen) : () => Infinity;
  const pairs = pair(
    turn.thrown.map((t) => counted.map((tip) => ({ off: away(t, tip), right: isRight(t, tip) }))),
    counted.length,
  );
  const darts = turn.thrown.map((thrown, i): JudgedDart => {
    const tip = counted[pairs[i]!];
    const all = seen.tips.map((t, i) => ({ tip: i, off: away(thrown, t) }));
    const [near] = all
      .filter((t) => t.off <= SAME_DART_MM && !counted.includes(seen.tips[t.tip]!))
      .sort((a, b) => a.off - b.off);
    const exact = tip?.segment === thrown.segment;
    const right = tip !== undefined && isRight(thrown, tip);
    const cause = !seen.boardFound ? "no-board" : thrown.hidden ? "hidden" : tip ? "wrong-segment" : "missed";
    return {
      thrown,
      cause: right ? null : cause,
      exact,
      saw: (tip && all[seen.tips.indexOf(tip)]) ?? null,
      uncounted: (!tip && near) || null,
    };
  });
  const extra = counted.filter((_, j) => !pairs.includes(j)).map((t) => seen.tips.indexOf(t));
  // Also for an empty board: a model that found no board didn't see that it is empty.
  const right = seen.boardFound && extra.length === 0 && darts.every((d) => d.cause === null);
  return { id: turn.id, file: picture.file, right, exact: right && darts.every((d) => d.exact), darts, extra };
}

const isRight = (thrown: Thrown, tip: Tip) => [thrown.segment, ...thrown.or].includes(tip.segment);

/**
 * In mm on the real board where somebody marked it, and otherwise on the one that the model found. With the real one, a tip
 * in the right place is that dart also when the model has the board wrong.
 */
function distances(picture: Picture, seen: Seen): (thrown: Thrown, tip: Tip) => number {
  const h = homography(picture.board ?? seen.calibration, CALIBRATION_MM);
  if (!h) throw new Error(`${picture.file}: the four points of the board can't be a board`);
  const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  return ({ place }, tip) =>
    "px" in place
      ? apart(applyHomography(h, place.px), applyHomography(h, tip))
      : apart(place.mm, { x: tip.boardX, y: tip.boardY });
}

/**
 * Which counted dart goes with which thrown one, or -1. As many pairs as possible, and then the smallest distance in total.
 * But when all darts can be right, they are: two that are close together can each be measured in the segment of the other.
 * The score is right then, so nobody has to correct it. It tries every way: there are three of each at most.
 */
function pair(options: { off: number; right: boolean }[][], counted: number): number[] {
  let best = { pairs: options.map(() => -1), count: 0, total: 0, whole: false };
  const go = (pairs: number[], count: number, total: number, right: boolean) => {
    const row = options[pairs.length];
    if (!row) {
      const whole = right && count === options.length && count === counted;
      const isBetter =
        whole !== best.whole ? whole : count > best.count || (count === best.count && total < best.total);
      if (isBetter) best = { pairs, count, total, whole };
      return;
    }
    row.forEach((o, j) => {
      if (o.off <= SAME_DART_MM && !pairs.includes(j)) go([...pairs, j], count + 1, total + o.off, right && o.right);
    });
    go([...pairs, -1], count, total, right);
  };
  go([], 0, 0, true);
  return best.pairs;
}
