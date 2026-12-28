/** What the screens show, in the order in which they show it. */
import type { Segment } from "@knurl/rules";
import type { JudgedDart, SawTip } from "./judge";
import type { Result, SavedTurn, Totals } from "./result";

export const CAUSES = ["missed", "wrong-segment", "hidden", "no-board"] as const;
export type Mistake = (typeof CAUSES)[number] | "extra";
/** Missed in two kinds: what the model didn't see at all, and what it saw but the page didn't count. */
export type CauseFilter = Mistake | "missed-unseen" | "missed-uncounted";

export const CAUSE_NAMES: Record<CauseFilter, string> = {
  missed: "Missed",
  "missed-unseen": "Saw nothing there",
  "missed-uncounted": "Saw it, but didn't count it",
  "wrong-segment": "Wrong segment",
  hidden: "Tip hidden",
  "no-board": "Board not found",
  extra: "Isn't there",
};

/** Which of the models has a turn right. With one model it is "both" or "neither". */
export type Part = "both" | "first" | "second" | "neither";
export const PARTS: Part[] = ["both", "first", "second", "neither"];

/** One turn as each of the models saw it: one or two. */
export interface TurnPair {
  id: string;
  part: Part;
  turns: SavedTurn[];
}

export interface Filter {
  part: Part | null;
  cause: CauseFilter | null;
}

export function pairsOf(results: Result[]): TurnPair[] {
  return results[0]!.turns.map((turn, i) => {
    const turns = results.map((r) => r.turns[i]!);
    const right = turns.map((t) => t.right);
    const part = right.every(Boolean) ? "both" : right.some(Boolean) ? (right[0] ? "first" : "second") : "neither";
    return { id: turn.id, part, turns };
  });
}

export const partName = (part: Part, names: string[]): string =>
  names.length < 2
    ? part === "both"
      ? "Right"
      : "Wrong"
    : { both: "Both right", first: `Only ${names[0]}`, second: `Only ${names[1]}`, neither: "Both wrong" }[part];

const isCause = (dart: JudgedDart, cause: CauseFilter): boolean => {
  if (cause === "missed-unseen") return dart.cause === "missed" && dart.uncounted === null;
  if (cause === "missed-uncounted") return dart.cause === "missed" && dart.uncounted !== null;
  return dart.cause === cause;
};

export function has({ darts, extra, seen }: SavedTurn, cause: CauseFilter): boolean {
  if (cause === "extra") return extra.length > 0;
  // Also when nothing was thrown: then there is no dart that has this cause, and the turn is still wrong.
  if (cause === "no-board") return !seen.boardFound;
  return darts.some((d) => isCause(d, cause));
}

export const countOf = ({ turns }: Result, cause: CauseFilter): number =>
  turns.reduce((n, t) => n + (cause === "extra" ? t.extra.length : t.darts.filter((d) => isCause(d, cause)).length), 0);

/** The most frequent of the first model on top. */
export const causesOf = (results: Result[]): (typeof CAUSES)[number][] =>
  CAUSES.toSorted((a, b) => countOf(results[0]!, b) - countOf(results[0]!, a));

export interface Group {
  title: string;
  pairs: TurnPair[];
}

/**
 * The turns that aren't right, in groups: first where only one model is right, because those tell the models apart. With
 * one model by its most frequent cause. A turn that is right in both only when somebody asks for those.
 */
export function groupsOf(results: Result[], names: string[], { part, cause }: Filter): Group[] {
  const pairs = pairsOf(results).filter(
    (p) => (part === null ? p.part !== "both" : p.part === part) && (!cause || p.turns.some((t) => has(t, cause))),
  );
  const groups: Group[] =
    results.length === 2 || part === "both"
      ? (["first", "second", "neither", "both"] as const).map((p) => ({
          title: p === "first" || p === "second" ? `${partName(p, names)} was right` : partName(p, names),
          pairs: pairs.filter((x) => x.part === p),
        }))
      : byCause(results, pairs);
  return groups.filter((g) => g.pairs.length > 0);
}

function byCause(results: Result[], pairs: TurnPair[]): Group[] {
  const causes = ([...CAUSES, "extra"] as const).toSorted((a, b) => countOf(results[0]!, b) - countOf(results[0]!, a));
  const mainOf = (p: TurnPair) => causes.find((c) => has(p.turns[0]!, c));
  return causes.map((c) => ({ title: CAUSE_NAMES[c], pairs: pairs.filter((p) => mainOf(p) === c) }));
}

/** With fewer mistakes than this, one more can change the answer. */
const ENOUGH_MISTAKES = 5;
/** Not "mostly": the most frequent one can be less than half of them. */
const MOST_OFTEN: Record<Mistake, string> = {
  missed: "misses darts most often",
  "wrong-segment": "takes darts for another segment most often",
  hidden: "goes wrong most often when the tip is hidden",
  "no-board": "fails to find the board most often",
  extra: "sees darts that aren't there most often",
};
const HOW_MANY = ["", "", "Two", "Three", "Four", "Five"];

export function mostOften(name: string, { causes, extra }: Totals): string {
  const counts = [...CAUSES.map((c) => [c, causes[c]] as const), ["extra", extra] as const].toSorted(
    (a, b) => b[1] - a[1],
  );
  const all = counts.reduce((n, [, count]) => n + count, 0);
  const [most, n] = counts[0]!;
  const same = counts.filter(([, count]) => count === n).length;
  if (all < ENOUGH_MISTAKES) return "Too few mistakes to say what goes wrong most.";
  if (same > 1) return `${HOW_MANY[same]} causes are just as frequent.`;
  return `${name} ${MOST_OFTEN[most]}: ${n} of its ${all} mistakes.`;
}

/** "Photo 7" for a number, and otherwise the name of the file. */
export const turnName = (id: string): string => (/^\d+$/.test(id) ? `Photo ${Number(id)}` : id.replace(/\.\w+$/, ""));

/** "Miss" as people write it. */
export const segmentName = (s: Segment): string => (s === "MISS" ? "Miss" : s);

/** What went wrong in a turn, the model with a mistake first. */
export function turnSays(turns: SavedTurn[], names: string[]): string {
  const did = turns.map(whatItDid);
  const [first, second] = did;
  if (second !== undefined && first === second) {
    if (first === NO_BOARD) return "Neither model found the board.";
    return first.startsWith(HIDDEN) ? `${first}.` : `Both models ${first}.`;
  }
  return turns
    .map((t, i) => ({ right: t.right, text: did[i]!.startsWith(HIDDEN) ? `${did[i]}.` : `${names[i]} ${did[i]}.` }))
    .toSorted((x, y) => Number(x.right) - Number(y.right))
    .map((s) => s.text)
    .join(" ");
}

const NO_BOARD = "didn't find the board";
/** Not something that a model did. */
const HIDDEN = "The tip of dart";

function whatItDid(turn: SavedTurn): string {
  const { right, darts, extra, seen } = turn;
  if (right) return "got this turn right";
  if (!seen.boardFound) return NO_BOARD;
  const wrong = darts.flatMap((d, i) => (d.cause ? [{ ...d, nth: i + 1 }] : []));
  if (wrong.length + extra.length > 1) return `got ${wrong.length + extra.length} darts wrong`;
  const [dart] = wrong;
  if (!dart) return "saw a dart that isn't there";
  if (dart.cause === "hidden") return `${HIDDEN} ${dart.nth} can't be seen`;
  if (dart.cause === "missed") return `missed dart ${dart.nth}`;
  const { segment } = tipOf(turn, dart.saw!);
  return `took dart ${dart.nth} for ${segment === "MISS" ? "a miss" : segment}`;
}

const tipOf = ({ seen }: SavedTurn, { tip }: SawTip) => seen.tips[tip]!;

export interface Cell {
  right: boolean;
  text: string;
}

/** A thrown dart in the table of one turn. */
export function cellOf(turn: SavedTurn, dart: number): Cell {
  const { thrown, cause, exact, saw, uncounted } = turn.darts[dart]!;
  const [counted, other] = [saw && tipOf(turn, saw), uncounted && tipOf(turn, uncounted)];
  if (cause === null)
    return {
      right: true,
      text: exact
        ? segmentName(thrown.segment)
        : `${segmentName(counted!.segment)}, or ${segmentName(thrown.segment)}: too close to tell`,
    };
  if (cause === "no-board") return { right: false, text: CAUSE_NAMES["no-board"] };
  const what = counted
    ? `${segmentName(counted.segment)} instead of ${segmentName(thrown.segment)}, ${Math.round(saw!.off)} mm off`
    : !other
      ? "Saw nothing there"
      : other.isDart
        ? "The page left it out"
        : `Too weak: ${other.confidence.toFixed(2)}`;
  const first = cause === "hidden" ? "Tip hidden. " : saw ? "" : "Missed. ";
  return { right: false, text: first + what };
}

/** A dart that isn't there, in the table of one turn. */
export const extraCell = (segment: Segment): Cell => ({
  right: false,
  text: segment === "MISS" ? "Miss, outside the board. There is no dart" : `${segment}, but there is no dart`,
});

/** The darts of a turn in one line of the list. */
export function briefly(turn: SavedTurn): Cell[] {
  if (turn.right) return [{ right: true, text: "Right" }];
  if (!turn.seen.boardFound) return [{ right: false, text: CAUSE_NAMES["no-board"] }];
  return [
    ...turn.darts.map(({ thrown, cause, saw }): Cell => {
      const segment = saw && segmentName(tipOf(turn, saw).segment);
      if (cause === null) return { right: true, text: segment! };
      if (cause === "hidden") return { right: false, text: CAUSE_NAMES.hidden };
      return { right: false, text: segment ? `${segment} for ${segmentName(thrown.segment)}` : CAUSE_NAMES.missed };
    }),
    ...turn.extra.map((tip) => ({
      right: false,
      text: `${CAUSE_NAMES.extra}: ${segmentName(turn.seen.tips[tip]!.segment)}`,
    })),
  ];
}
