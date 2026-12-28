/** What the screens show, in the order in which they show it. */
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

export const has = ({ darts, extra }: SavedTurn, cause: CauseFilter): boolean =>
  cause === "extra" ? extra.length > 0 : darts.some((d) => isCause(d, cause));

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
const MOSTLY: Record<Mistake, string> = {
  missed: "mostly misses darts",
  "wrong-segment": "mostly takes darts for another segment",
  hidden: "mostly goes wrong when the tip is hidden",
  "no-board": "mostly doesn't find the board",
  extra: "mostly sees darts that aren't there",
};

export function mostlyWrong(name: string, { causes, extra }: Totals): string {
  const counts = [...CAUSES.map((c) => [c, causes[c]] as const), ["extra", extra] as const].toSorted(
    (a, b) => b[1] - a[1],
  );
  const all = counts.reduce((n, [, count]) => n + count, 0);
  const [[most, n], [, next]] = counts as [(typeof counts)[0], (typeof counts)[0]];
  if (all < ENOUGH_MISTAKES || n === next) return "Too few mistakes to say what goes wrong most.";
  return `${name} ${MOSTLY[most]}: ${n} of its ${all} mistakes.`;
}

/** "Photo 7" for a number, and otherwise the name of the file. */
export const turnName = (id: string): string => (/^\d+$/.test(id) ? `Photo ${Number(id)}` : id.replace(/\.\w+$/, ""));

/** What went wrong in a turn, the model with a mistake first. */
export function turnSays(turns: SavedTurn[], names: string[]): string {
  if (turns.length === 2 && turns.every((t) => t.right)) return "Both models got this turn right.";
  const says = turns.map((t, i) => ({ right: t.right, text: oneSays(t, names[i]!) }));
  return [...new Set(says.toSorted((a, b) => Number(a.right) - Number(b.right)).map((s) => s.text))].join(" ");
}

function oneSays(turn: SavedTurn, name: string): string {
  const { right, darts, extra, seen } = turn;
  if (right) return `${name} got this turn right.`;
  if (!seen.boardFound) return `${name} didn't find the board.`;
  const wrong = darts.flatMap((d, i) => (d.cause ? [{ ...d, nth: i + 1 }] : []));
  if (wrong.length + extra.length > 1) return `${name} got ${wrong.length + extra.length} darts wrong.`;
  const [dart] = wrong;
  if (!dart) return `${name} saw a dart that isn't there.`;
  if (dart.cause === "hidden") return `The tip of dart ${dart.nth} can't be seen.`;
  return dart.cause === "missed"
    ? `${name} missed dart ${dart.nth}.`
    : `${name} took dart ${dart.nth} for ${tipOf(turn, dart.saw!).segment}.`;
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
      text: exact ? thrown.segment : `${counted!.segment}, or ${thrown.segment}: too close to tell`,
    };
  if (cause === "no-board") return { right: false, text: CAUSE_NAMES["no-board"] };
  const what = counted
    ? `${counted.segment} instead of ${thrown.segment}, ${Math.round(saw!.off)} mm off`
    : !other
      ? "Saw nothing there"
      : other.isDart
        ? "The page left it out"
        : `Too weak: ${other.confidence.toFixed(2)}`;
  const first = cause === "hidden" ? "Tip hidden. " : saw ? "" : "Missed. ";
  return { right: false, text: first + what };
}

/** The darts of a turn in one line of the list. */
export function briefly(turn: SavedTurn): Cell[] {
  if (turn.right) return [{ right: true, text: "Right" }];
  if (!turn.seen.boardFound) return [{ right: false, text: CAUSE_NAMES["no-board"] }];
  return [
    ...turn.darts.map(({ thrown, cause, saw }): Cell => {
      const segment = saw && tipOf(turn, saw).segment;
      if (cause === null) return { right: true, text: segment! };
      if (cause === "hidden") return { right: false, text: CAUSE_NAMES.hidden };
      return { right: false, text: segment ? `${segment} for ${thrown.segment}` : CAUSE_NAMES.missed };
    }),
    ...turn.extra.map((tip) => ({ right: false, text: `${CAUSE_NAMES.extra}: ${turn.seen.tips[tip]!.segment}` })),
  ];
}
