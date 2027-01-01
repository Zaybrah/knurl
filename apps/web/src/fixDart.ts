import { fromSnapshot, type ClientMessageInput, type GameSnapshot } from "@knurl/protocol";
import {
  dartsLostBy,
  GameError,
  madeFinish,
  turnDarts,
  visitAfter,
  type Dart,
  type GameState,
  type Segment,
  type TurnSummary,
} from "@knurl/rules";
import type { PhoneText, Question } from "./askFirst";
import { isComputersTurn } from "./computersTurn";
import { turnAt } from "./format";
import { likelyAnswers } from "./likelyAnswers";

/** A dart in the score. */
export interface DartRef {
  game: string;
  turn: number;
  index: number;
}

/** One that somebody chose to fix. `was`: the darts of its turn at that moment. */
export interface Chosen<Ref extends DartRef = DartRef> {
  ref: Ref;
  was: readonly Segment[];
}

/** `to`: what it was, or null when it was never a dart. */
export interface Answer {
  to: Segment | null;
  /** What it does to the visit. */
  result: "Bust" | "Wins" | null;
}

/** What to say after it. A new object each time. */
export interface Fixed {
  text: string;
  /** Stays longer: there is something to do. */
  long?: boolean;
  putBack?: PutBack;
  /** Nothing was done: somebody else changed that turn. */
  changed?: true;
}
/** The dart that was there, for as long as the visit is as it was left: `now`. */
export interface PutBack extends DartRef {
  dart: Dart;
  now: readonly Segment[];
  /** It was taken out of the turn that is on: it can only be thrown again. */
  again: boolean;
}

export const changed = (): Fixed => ({
  text: "The darts changed just now. Tap the wrong one again.",
  long: true,
  changed: true,
});

/** What to say when an undo takes the last dart out of the turn that is on. */
export function removed(game: string, { turn, darts }: Pick<TurnSummary, "turn" | "darts">): Fixed {
  const index = darts.length - 1;
  const dart = placed(darts[index]!);
  const now = darts.slice(0, index).map((d) => d.segment);
  return { text: `Removed ${dart.segment}`, putBack: { game, turn, index, dart, now, again: true } };
}

/** Only what somebody threw, without what the game made of it. */
const placed = ({ segment, x, y }: Dart): Dart => ({
  segment,
  ...(x !== undefined && y !== undefined && { x, y }),
});

/** What a camera phone says about it, or null for what it says otherwise. The score itself shows what was fixed. */
export function onCamera(
  selected: DartRef | null,
  question: Question | null,
  fixed: Fixed | null,
  missing: Segment | null = null,
): PhoneText | null {
  if (question) return question.onCamera;
  if (selected) {
    const line = missing ? "Press the score of the missing dart." : "Press what it was, or tap the board.";
    return { status: `Fix dart ${selected.index + 1}`, line };
  }
  return fixed?.changed ? { status: "Darts changed", line: "Tap the wrong one again." } : null;
}

/** The darts of a turn, as far as the page has it. */
export const dartsOf = (game: GameState | null, turn: number): Segment[] =>
  ((game && turnAt(game, turn)?.darts) ?? []).map((d) => d.segment);

/** More darts after them don't matter. */
export const beginsWith = (all: readonly Segment[], first: readonly Segment[]) => first.every((s, i) => all[i] === s);

/**
 * Whether the dart that somebody chose is still that one. "gone": there is none in its place, or it is another game.
 * "changed": the darts of that turn did, so another one can stand there now. `onlyNow`: a dart of a turn that is over
 * isn't there any more, nor one of the computer. `check`: that turn can still be fixed, because the cameras saw a fourth
 * dart in it.
 */
export function stillChosen(
  { ref, was }: Chosen,
  game: GameState | null,
  id: string | undefined,
  onlyNow = false,
  check: number | null = null,
): "there" | "gone" | "changed" {
  const isOver = onlyNow && ref.turn !== check && (ref.turn !== game?.turnIndex || isComputersTurn(game));
  const now = ref.game === id && !isOver ? dartsOf(game, ref.turn) : [];
  if (now[ref.index] === undefined) return "gone";
  return beginsWith(now, was) ? "there" : "changed";
}

/** The server doesn't have this dart, or not any more: it says so itself. */
function known<T>(work: () => T): T | null {
  try {
    return work();
  } catch (e) {
    if (e instanceof GameError) return null;
    throw e;
  }
}

/**
 * What an answer sends. When no later dart goes with it nobody was asked, so it says so: one can be on its way here, and the
 * server refuses it then. `source`: see useFixDart.
 */
export function commandFor(
  snapshot: GameSnapshot,
  { ref: { game, turn, index }, was }: Chosen,
  to: Dart | null,
  source: { source?: "manual" } = {},
): Extract<ClientMessageInput, { type: "correct" | "remove" }> {
  const lost = known(() => dartsLostBy(fromSnapshot(snapshot), turn, index, to));
  const at = {
    turn,
    index,
    was: { game, darts: [...was] },
    ...source,
    ...(lost?.darts === 0 && { takesNone: true as const }),
    // The other home can have thrown one more since somebody was asked.
    ...(snapshot.config.boards && lost && lost.darts > 0 && { takes: lost.darts }),
  };
  return to ? { type: "correct", ...at, dart: to } : { type: "remove", ...at };
}

/**
 * The dart that has no place in `check`, a turn that is over with one that was never a dart, once somebody has thrown
 * since. Before that "No dart" gives the turn back, and then it can still be added. `hit`: what the cameras saw it hit.
 */
export const missingDart = (game: GameState | null, check: number | null, hit: Segment | null): Segment | null =>
  game && check !== null && (game.turnIndex > check + 1 || turnDarts(turnAt(game, game.turnIndex)!) > 0) ? hit : null;

/**
 * What it probably was, the nearest wire first, then a miss, and no dart at all. `missing`: see missingDart. That one goes
 * first, and "No dart" goes: a miss would take its place in the score.
 */
export function answersFor(
  snapshot: GameSnapshot,
  game: GameState,
  { turn, index }: DartRef,
  missing: Segment | null = null,
): Answer[] {
  const dart = turnAt(game, turn)!.darts[index]!;
  const isMiss = dart.segment === "MISS";
  // In a turn that is over it would become a miss, such as those that a Next filled in.
  const canBeNone = !missing && (!isMiss || turn === game.turnIndex);
  const likely = likelyAnswers(dart);
  const all: (Segment | null)[] = missing ? [missing, ...likely.filter((s) => s !== missing)] : [...likely];
  if (!isMiss && missing !== "MISS") all.push("MISS");
  if (canBeNone) all.push(null);
  return all.map((to) => {
    const visit = known(() => visitAfter(fromSnapshot(snapshot), turn, index, to && { segment: to }));
    return { to, result: visit?.bust ? "Bust" : visit?.win ? "Wins" : null };
  });
}

/**
 * Whether a turn goes on after a fix (`left`: with so many darts): it was full or a bust, so it went over to the other board by itself, and
 * nobody has thrown since. After a Next the rest of it was filled up with misses. `after`: with a miss in the place of
 * that dart. Without it that can still be a bust.
 */
const comesBack = (
  game: GameState,
  { turn, player, darts }: TurnSummary,
  after: Pick<TurnSummary, "bust"> & { win: unknown },
  left: number,
) => {
  const { boards } = game.log.config;
  return (
    boards !== undefined &&
    !darts.at(-1)?.auto &&
    !after.bust &&
    !after.win &&
    left < 3 &&
    turn === game.turnIndex - 1 &&
    boards[player] !== boards[game.currentPlayer] &&
    turnDarts(turnAt(game, game.turnIndex)!) === 0
  );
};

/** What the visit is after an answer, and what to say then. Null when the server doesn't have this dart yet. */
export function outcome(
  snapshot: GameSnapshot,
  game: GameState,
  ref: DartRef,
  to: Dart | null,
): { now: readonly Segment[]; fixed: Fixed } | null {
  const { turn, index } = ref;
  const window = fromSnapshot(snapshot);
  const after = known(() => visitAfter(window, turn, index, to));
  const lost = known(() => dartsLostBy(window, turn, index, to));
  if (!after || !lost) return null;
  const before = turnAt(game, turn)!;
  // A turn that is over is filled up with misses, and somebody can have given the last one of those a score.
  const thrown = after.darts.slice(0, after.darts.findLastIndex((d) => !d.auto) + 1);
  const left = to ? thrown : before.darts.filter((_, i) => i !== index);
  if (comesBack(game, before, after, left.length)) {
    const is = to ? `${to.segment === "MISS" ? "a miss" : to.segment} now` : "gone";
    return { now: left.map((d) => d.segment), fixed: { text: `Dart ${index + 1} is ${is}. You're up again.` } };
  }
  const now = after.darts.map((d) => d.segment);
  const isOn = turn === game.turnIndex;
  const is = !to && isOn ? "gone" : !to || to.segment === "MISS" ? "a miss now" : `${to.segment} now`;
  const text = `Dart ${index + 1} is ${is}.`;
  const wasOver = before.bust || before.win || madeFinish(game, before);
  const isOver = after.bust || after.win || after.made;
  // What was thrown while the turn was over isn't in the score, and no camera counts it any more.
  if (isOn && wasOver && !isOver && now.length < 3)
    return { now, fixed: { text: `${text} Is there another dart in the board? Tap it.`, long: true } };
  // Nothing brings back what went with it.
  if (lost.darts > 0) return { now, fixed: { text } };
  return { now, fixed: { text, putBack: { ...ref, dart: placed(before.darts[index]!), now, again: !to && isOn } } };
}

/** `game`: what the page shows of it. */
export function canPutBack(back: PutBack, snapshot: GameSnapshot, game: GameState): boolean {
  const { turn, index, dart, now, again } = back;
  const darts = dartsOf(game, turn);
  if (back.game !== snapshot.id || !beginsWith(darts, now)) return false;
  // A turn that is over has three, or was closed by its last dart.
  if (again) return !game.turnClosed && darts.length === now.length;
  // It can end the visit again, and then what was thrown since would go. Nobody asks here.
  return known(() => dartsLostBy(fromSnapshot(snapshot), turn, index, dart))?.darts === 0;
}
