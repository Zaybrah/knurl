import type { Point } from "@knurl/detector-onnx";
import { chanceOf, margin, type Margin } from "./chance";
import type { Seen, Source } from "./format";
import { type Cause, judge, type JudgedTurn, pictureOf } from "./judge";

export interface Share {
  right: number;
  of: number;
  margin: Margin;
}

/** Of the code, not of the model. Another version can give other figures for the same model and photos. */
export interface Versions {
  /** The detector, with the ONNX Runtime: what a model sees in a photo. */
  detector: string;
  /** The rules of the page for what counts as a dart, and those of the Lab for which one it is. */
  rules: string;
}

export interface Totals {
  turns: Share;
  /** Without the segments that a doubtful dart can be as well. */
  exactTurns: number;
  /** The darts of one turn have the same light and camera, so the real margin is wider. Go by the turns. */
  darts: Share;
  exactDarts: number;
  causes: Record<Cause, number>;
  /** Darts that nobody threw. They are no share of anything, so there is no margin. */
  extra: number;
}

/**
 * What one model makes of one source. The same photos, model and versions give the same file, so there is no date, path or
 * computer in it. What the model saw is in it as well, so a figure can be worked out again later.
 */
export interface Result {
  format: 1;
  source: { name: string; boardIsKnown: boolean; fingerprint: string };
  /** The SHA-256 of the model file: a name can be given to another file. */
  model: string;
  versions: Versions;
  totals: Totals;
  /** Without a picture that has all their darts in it. They don't count as right or wrong. */
  withoutPicture: string[];
  turns: SavedTurn[];
}

export interface SavedTurn extends JudgedTurn {
  /** The SHA-256 of the photo. */
  picture: string;
  /** The real points of the board, when somebody marked them. */
  board: Point[] | null;
  /** With the points of the board that the model found. */
  seen: Seen;
}

/** `seen`: what the model saw, by the SHA-256 of the picture. */
export function resultOf(
  source: Source,
  model: string,
  seen: ReadonlyMap<string, Seen>,
  { detector, rules }: Versions,
): Result {
  const withoutPicture: string[] = [];
  const turns = source.turns.flatMap((turn) => {
    const picture = pictureOf(turn);
    if (!picture) {
      withoutPicture.push(turn.id);
      return [];
    }
    const saw = seen.get(picture.sha256);
    if (!saw) throw new Error(`${picture.file}: the model didn't look at this picture`);
    return [{ ...judge(turn, picture, saw), picture: picture.sha256, board: picture.board, seen: saw }];
  });
  const { name, boardIsKnown, fingerprint } = source;
  return {
    format: 1,
    source: { name, boardIsKnown, fingerprint },
    model,
    versions: { detector, rules },
    totals: totalsOf(turns),
    withoutPicture,
    turns,
  };
}

function totalsOf(turns: JudgedTurn[]): Totals {
  const darts = turns.flatMap((t) => t.darts);
  const share = (right: number, of: number): Share => ({ right, of, margin: margin(right, of) });
  const count = (cause: Cause | null) => darts.filter((d) => d.cause === cause).length;
  return {
    turns: share(turns.filter((t) => t.right).length, turns.length),
    exactTurns: turns.filter((t) => t.exact).length,
    darts: share(count(null), darts.length),
    exactDarts: darts.filter((d) => d.exact).length,
    causes: {
      "no-board": count("no-board"),
      hidden: count("hidden"),
      missed: count("missed"),
      "wrong-segment": count("wrong-segment"),
    },
    extra: turns.reduce((sum, t) => sum + t.extra.length, 0),
  };
}

export const textOf = (result: Result): string => `${JSON.stringify(result, null, 2)}\n`;

export interface Comparison {
  both: string[];
  onlyFirst: string[];
  onlySecond: string[];
  neither: string[];
  /** See chanceOf. */
  chance: number;
  canBeChance: boolean;
}

/** Below this a difference isn't called chance any more: 6 turns against 0 is enough, 5 against 0 isn't. */
const RARE = 0.05;

/** Turn by turn, because both models saw the same pictures. */
export function compare(first: Result, second: Result): Comparison {
  if (first.source.fingerprint !== second.source.fingerprint)
    throw new Error("These results aren't about the same photos, so they can't be compared.");
  if (first.versions.detector !== second.versions.detector || first.versions.rules !== second.versions.rules)
    throw new Error(
      "These results were made with different versions of Knurl, so the difference isn't only the model's.",
    );
  const rightIn = (r: Result) => new Set(r.turns.filter((t) => t.right).map((t) => t.id));
  const [a, b] = [rightIn(first), rightIn(second)];
  const turns = (inA: boolean, inB: boolean) =>
    first.turns.map((t) => t.id).filter((id) => a.has(id) === inA && b.has(id) === inB);
  const [onlyFirst, onlySecond] = [turns(true, false), turns(false, true)];
  const chance = chanceOf(onlyFirst.length, onlySecond.length);
  return {
    both: turns(true, true),
    onlyFirst,
    onlySecond,
    neither: turns(false, false),
    chance,
    canBeChance: chance >= RARE,
  };
}
