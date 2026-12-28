import type { CameraStatus, Member } from "@knurl/protocol";
import type { DetectorEvent } from "@knurl/protocol/detector";
import { isComputer, type GameState, type Segment } from "@knurl/rules";
import { useEffect, useRef, useState } from "react";
import { CHECK_DARTS } from "./format";
import { notAddedText } from "./notAdded";
import type { ShownStatus } from "./shownStatus";
import type { SpotHint } from "./spotHints";

/** A visit in a game. */
export interface Place {
  game: string;
  turn: number;
  /** The game was won before this dart. It can still count: another camera may have been wrong about the last one. */
  over?: boolean;
}

/** The visit for what the camera sees now. */
export const placeOf = (now: { game: Pick<GameState, "finished">; expect: Place } | null): Place | null =>
  now && { game: now.expect.game, turn: now.expect.turn, ...(now.game.finished && { over: true }) };

/** How many darts it saw while there was nothing to score. */
export const unasked = (darts: Counted["darts"]) => darts.filter((d) => !d || d.over).length;

/** What the camera counted for itself, which can be something else than what is in the score. */
export interface Counted {
  /** The darts that are in the board as far as it knows: for which visit it counted each, or null without a game. */
  darts: readonly (Place | null)[];
  /** The last game in which it counted one. */
  game: string | null;
  /** The visit in which it last counted a dart, or began to count. */
  upTo: Place | null;
  /** The darts of a visit that a person ended, for when that is undone (see visitEnds). */
  taken?: readonly (Place | null)[] | undefined;
  /** They are out of sight, and the camera doesn't know whether they are out (see DetectorEvent). */
  unsure?: boolean;
  /** For how long they were out of sight when that began, in ms. */
  goneFor?: number | undefined;
}

export const NOTHING_COUNTED: Counted = { darts: [], game: null, upTo: null };

/**
 * `e`: what the camera saw, that it began to count (see EmptyFirst), or that a person ended the visit or took that back.
 * `place`: null without a game.
 */
export function countedAfter(
  before: Counted,
  e: DetectorEvent | "counts" | "over" | "back",
  place: Place | null = null,
): Counted {
  const { darts, game, upTo, taken } = before;
  if (e === "counts") return { ...before, upTo: place };
  if (e === "over") return { darts: [], game, upTo, taken: taken ?? darts };
  if (e === "back") return { darts: taken ?? darts, game, upTo };
  if (e.type === "unsure") return { ...before, unsure: e.unsure, goneFor: e.goneFor };
  if (e.type === "aside") return before;
  if (e.type === "dart") return { darts: [...darts, place], game: place?.game ?? game, upTo: place };
  // When it starts, it looks from scratch: what is still in the board is new to it.
  return e.type === "takeout" || e.status === "starting" ? { darts: [], game, upTo } : before;
}

/** What it counted since the last empty board is of this turn, also when that hadn't begun yet. */
export function countedIn(before: Counted, turn: number): Counted {
  const to = (d: Place | null) => d && { ...d, turn };
  return { ...before, darts: before.darts.map(to), upTo: to(before.upTo) };
}

/** A person took out what was never a dart. `left`: how many the visit has now. Another camera can have counted that one. */
export function withoutOne(before: Counted, { game, turn }: Place, left: number): Counted {
  const isIn = (d: Place | null) => d?.game === game && d.turn === turn;
  const darts = before.darts.filter((d, i) => !isIn(d) || before.darts.slice(0, i).filter(isIn).length < left);
  return { ...before, darts };
}

/**
 * Whether people entered the darts of a visit that is over, while the camera counted nothing in it and nothing since. Not
 * for a visit that someone skipped: its misses were filled in. Nor for one of the computer.
 */
export function missedVisit(id: string, game: GameState, { upTo }: Counted): boolean {
  if (upTo?.game !== id) return false;
  return [game.previousTurn, ...game.turns].some(
    (t) =>
      t &&
      !isComputer(game.log.config, t.player) &&
      t.turn > upTo.turn &&
      t.turn < game.turnIndex &&
      (t.entered !== undefined || t.darts.some((d) => !d.auto)),
  );
}

/** After the camera is ready it needs a moment to see that the board is empty. No need to ask for anything yet. */
export const SETTLE_MS = 2000;
/** After a change of turn, people are still pulling the darts out. */
export const PULLING_MS = 10_000;
/** So long without a dart, with the board in view, and something may be wrong. */
export const NOTHING_SEEN_MS = 60_000;
/**
 * So long out of sight before the page asks whether the darts are out, or as long as it takes to be in doubt at all: a
 * slow phone needs more than a few seconds for its five looks. A weak dart that was still in the board came back
 * within about 3 seconds. Sooner when nothing can be added to the visit: the next throw is another player's.
 */
export const DARTS_OUT_MS = { open: 5000, full: 3000 };
/**
 * Someone who was asked to take the darts out has done that by now, so the camera sees something else in them. Longer
 * after a whole turn: people often look at their darts for a while.
 */
export const STILL_THERE_MS = { open: 15_000, full: 30_000 };

export interface CountingText {
  /** None when the camera has a problem, which says it all. */
  status?: string;
  line?: string | undefined;
  /** Darts don't count now, or not all of them. */
  unsure?: true;
  /** It asks to take darts out. After a while there may be none, and then the page says something else (see stillThere). */
  asks?: true;
  /** It asks whether the board is empty. The status is the button that says so. */
  isEmpty?: true;
  /** It waits for an empty board while another camera counts. That one ends the turns, so this one may never begin. */
  others?: true;
  /** Something that should be out keeps it from counting, or from counting every dart, and the others should know. */
  stuck?: true;
  /** The line shows with the phone on its side too: without it the status says too little. */
  always?: true;
}

const NOTHING_SEEN = {
  none: "No darts seen lately. Tap them below.",
  "cut-off": "Tap darts below, or aim the phone at the bull.",
  far: "Tap darts below, or move the phone closer.",
  steep: "Tap darts below, or move the phone to the front.",
};

/** Whether another camera may still see the darts, so that this one needn't ask whether they are out. */
export const mayStillSee = ({ camera }: Pick<Member, "camera">): boolean =>
  camera?.status === "watching" && !camera.asksDartsOut;

/** Which status to show for a camera (see useShownCameras). */
type Shown = (m: Member) => CameraStatus | undefined;

/**
 * Whether a camera in the room counts the darts of this turn. Also while somebody is in front of the board for a moment,
 * and while it asks whether the darts are out. And an outside camera that says nothing about itself.
 */
export const countsTurn = (members: readonly Member[], shown: Shown, turn: number): boolean =>
  members.some(
    (m) =>
      m.role === "camera" &&
      (m.camera ? shown(m) === "watching" && m.camera.leavesTurn !== turn : m.name !== undefined),
  );

/**
 * Whether people have to finish this turn, because a camera leaves it to them (see EmptyFirst). Not while another one
 * counts: that one finishes it.
 */
export const peopleFinish = (members: readonly Member[], shown: Shown, turn: number): boolean =>
  members.some((m) => m.camera?.leavesTurn === turn) && !countsTurn(members, shown, turn);

/**
 * Whether people have to look for a dart that a camera left out in this turn (see AsideDart), or may have missed, because
 * something that should be out takes its place. Then only once the turn has a dart in the score (`darts`): before that
 * nobody has thrown, perhaps. Not while another one counts: that one may have counted it.
 */
export const dartMissing = (members: readonly Member[], shown: Shown, turn: number, darts: number): boolean => {
  const isFull = (m: Member) => darts > 0 && darts < 3 && m.camera?.asksEmpty === true && shown(m) === "watching";
  const others = members.filter((m) => m.camera?.missesDart !== turn && !isFull(m));
  return others.length < members.length && !countsTurn(others, shown, turn);
};

/** What people can do now: `over`: nothing can be added to the visit. Without a connection the board can't be tapped. */
interface Hands {
  over: boolean;
  connected: boolean;
}

export const COUNTS = "Counting darts";
/** Its darts are in the score already, or will be: tapping them would count them twice. */
const ANOTHER_COUNTS = { status: "Not counting yet", line: "Another camera counts.", unsure: true } as const;
/** After a while. The other camera's turns go on, so there is no hurry. */
export const BEGIN_TOO: CountingText = {
  ...ANOTHER_COUNTS,
  ...{ line: "Board empty? Press here.", others: true, isEmpty: true, always: true },
};
export const CHECK_THE_20 = "Check the 20";
export const WHOSE_BOARD = "Whose board?";
/** The status above it is a button then, for this line too. */
export const PRESS_HERE = "Press here.";

/**
 * What the page says when darts that should be out are still there after a while (see STILL_THERE_MS). Null: what it said
 * is still right. With darts in the score the empty board isn't the question: a press would leave the turn on, and the
 * camera may have counted some of them. `darts`: how many the turn has in the score.
 */
export function stillThere({ over, darts, connected }: Hands & { darts: number }): CountingText | null {
  if (over || darts >= 3) {
    const line = connected ? "Press Darts out before the next throw." : undefined;
    return { status: "Darts out?", line, unsure: true };
  }
  if (darts > 0)
    return connected ? { status: "Dart missing?", line: "Not in the score? Tap it below.", stuck: true } : null;
  // Also right with a real dart in the board: then people tap it.
  const line = connected ? "If so, press here. If not, tap your darts." : "If so, press here.";
  return { status: "Board empty?", line, unsure: true, isEmpty: true, stuck: true, always: true };
}

/** What the page says while nothing that is thrown here counts. */
export type Away = Pick<CountingText, "line"> & { status: string };

/** What the page says during a game: whether a dart counts now, and if not, why and what to do. See `text`. */
export function countingText(now: Parameters<typeof text>[0] & Hands): CountingText {
  const said = text(now);
  // That helps without a connection too.
  if (now.doubtsTwenty && !now.connected) return { ...said, line: PRESS_HERE };
  return now.connected ? said : { ...said, line: undefined };
}

/**
 * `waiting`: it hasn't seen an empty board yet (see EmptyFirst). `settling`: it only just started to look.
 * `darts`: how many the turn has in the score. `over`: nothing can be added to it. `fourth`: the cameras saw one more. `counted`: what the camera counted for
 * itself. `place`: the visit that is being played. `pulling`: it only just began. `longWithout`: the board has been in view
 * for a minute of this game. `missed`: see missedVisit. `hint`: what would make the camera see better. `maybeOut`: it asks
 * whether the darts are out. `doubtsTwenty`: it isn't sure which number is the 20, so nothing counts. `leftToPeople`: it
 * counts nothing in this turn (see EmptyFirst). `anotherCounts`: another camera does (see countsTurn). `missing`: it left out
 * a dart (see dartMissing). `notAdded`: darts that waited for a connection and were refused. `away`: what to say while the
 * computer or the other home is up.
 */
function text({
  status,
  doubtsTwenty,
  leftToPeople,
  anotherCounts,
  waiting,
  settling,
  darts,
  over,
  fourth,
  connected,
  counted,
  place,
  pulling,
  longWithout,
  missed,
  hint,
  maybeOut,
  missing,
  notAdded,
  away,
}: {
  status: ShownStatus;
  doubtsTwenty: boolean;
  leftToPeople: boolean;
  anotherCounts: boolean;
  waiting: boolean;
  settling: boolean;
  darts: number;
  over: boolean;
  fourth: boolean;
  connected: boolean;
  counted: Counted;
  place: Place;
  pulling: boolean;
  longWithout: boolean;
  missed: boolean;
  hint: SpotHint | null;
  maybeOut: boolean;
  missing: boolean;
  notAdded: readonly Segment[] | null;
  away: Away | null;
}): CountingText {
  if (doubtsTwenty)
    return { status: CHECK_THE_20, line: `${PRESS_HERE}${over || away ? "" : " Until then, tap your darts."}` };
  if (away) {
    // Without a view of the board that comes first.
    if (status !== "ready" && status !== "starting") return away.line === undefined ? {} : { line: away.line };
    return { status: status === "ready" ? away.status : "Starting", line: away.line, unsure: true };
  }
  if (status === "starting" || (status === "ready" && waiting && settling))
    return { status: "Starting", line: `Darts don't count yet.${over ? "" : " Tap them below."}`, unsure: true };
  if (status !== "ready") return over ? {} : { line: "Tap darts below." };
  if (leftToPeople && anotherCounts) return ANOTHER_COUNTS;
  if (waiting && anotherCounts) return { ...ANOTHER_COUNTS, others: true };
  if (leftToPeople)
    return connected
      ? { status: "Finish this turn", line: "Tap the rest, then press Darts out.", unsure: true }
      : { status: "Not counting yet", unsure: true };
  if (waiting) {
    const asks = { unsure: true, asks: true } as const;
    if (over || darts >= 3) return { status: "Take the darts out", line: "Then the camera counts.", ...asks };
    if (darts === 0) return { status: "Take old darts out", line: "Tap new ones below.", ...asks };
    // Not to take them out: that ends the turn, and the rest of it would be lost.
    if (!connected) return { status: "Not counting yet", unsure: true };
    return { status: "Tap this turn", line: "The camera counts the next one.", unsure: true };
  }
  if (maybeOut) {
    const full = over || darts >= 3;
    const line = full ? "Press Darts out before the next throw." : "Then press Darts out. If not, throw on.";
    return { status: "Darts out?", line };
  }
  if (fourth) return { status: CHECK_DARTS, line: "Wrong one? Tap it." };
  if (over) return { status: "Take the darts out" };
  // The camera counts three darts until it has seen an empty board, so one that stays in takes the place of a new one.
  const fromBefore = counted.darts.some((d) => d?.game !== place.game || (d.turn !== place.turn && !pulling));
  if (fromBefore) return { status: "Take all darts out", line: "Not counted? Tap below.", unsure: true, asks: true };
  if (notAdded && connected) return notAddedText(notAdded);
  // Without a connection the board can't be tapped.
  if (missing && connected && darts < 3) return { status: "Dart missing?", line: "Not in the score? Tap it below." };
  // Only until it counts one: a phone that works shouldn't be moved.
  const nothingYet = counted.game !== place.game && longWithout;
  if (!nothingYet && !missed) return { status: COUNTS };
  const line = hint === null && nothingYet ? "No darts seen yet. Tap them below." : NOTHING_SEEN[hint ?? "none"];
  return { status: COUNTS, line };
}

/** True once `ms` have passed for this key, counting only the time while `runs`. Another key starts again. */
export function useAfter(key: string | null, ms: number, runs = true): boolean {
  const [done, setDone] = useState<string | null>(null);
  const [last, setLast] = useState(key);
  const left = useRef<{ key: string; ms: number } | null>(null);
  // Also when it comes back to an earlier key, for example after an undo.
  if (last !== key) {
    setLast(key);
    setDone(null);
  }
  useEffect(() => {
    if (left.current?.key !== key) left.current = null;
    if (key === null || !runs) return;
    const wait = left.current?.key === key ? left.current.ms : ms;
    const since = performance.now();
    const timer = setTimeout(() => setDone(key), wait);
    return () => {
      clearTimeout(timer);
      left.current = { key, ms: Math.max(0, wait - (performance.now() - since)) };
    };
  }, [key, ms, runs]);
  return key !== null && done === key;
}
