import { TurnTracker } from "@knurl/protocol/detector";
import { segmentAt } from "@knurl/rules";
import { beforeEach, expect, it } from "vitest";
import { EMPTY_LOOKS, EmptyFirst } from "./emptyFirst";

const tip = (x: number, y: number) => ({ boardX: x, boardY: y, segment: segmentAt(x, y), confidence: 0.9 });
const [T20, S6, D3] = [tip(0, -102), tip(120, 0), tip(0, 165)];
/** Printed on the board, outside the double ring. */
const LOGO = tip(130, 135);

let turn: string | false | null;
let waits: (number | null)[];
let emptied: number;
/** The darts that the turn has in the score. */
let scored: number;
let lefts: (string | null)[];
let first: EmptyFirst;
let tracker: TurnTracker;
beforeEach(() => {
  [turn, waits, emptied, scored, lefts] = ["g 0", [], 0, 0, []];
  first = new EmptyFirst(
    () => turn,
    (w) => waits.push(w),
    () => emptied++,
    () => scored,
    (t) => lefts.push(t),
  );
  start();
});

/** The detector starts, as after a reload. */
function start() {
  tracker = new TurnTracker();
  first.passes({ type: "status", status: "starting" });
}
/** So many looks at these darts, through the tracker that the page uses. Gives what counts. */
function look(times: number, ...darts: ReturnType<typeof tip>[]) {
  const out: string[] = [];
  for (let i = 0; i < times; i++) {
    first.look({ boardFound: true, darts });
    for (const e of tracker.update({ boardFound: true, darts }))
      if (first.passes(e) && e.type !== "status") out.push(e.type === "dart" ? e.dart.segment : e.type);
  }
  return out;
}

it("doesn't count the darts that were in the board, but they end the turn when they come out", () => {
  expect(look(20, T20, S6)).toEqual([]);
  expect(waits).toEqual([1]);
  // One of them comes out first.
  expect(look(20, S6)).toEqual([]);
  expect(look(20)).toEqual(["takeout"]);
  turn = "g 1";
  expect(waits).toEqual([1, null]);
  expect(look(5, T20)).toEqual(["T20"]);
  expect(look(5, T20, S6)).toEqual(["S6"]);
  expect(look(10)).toEqual(["takeout"]);
});

it("also with a third dart that is thrown meanwhile, tapped or not", () => {
  look(20, T20, S6);
  expect(look(20, T20, S6, D3)).toEqual([]);
  expect(look(20)).toEqual(["takeout"]);
  turn = "g 1";
  expect(look(5, T20)).toEqual(["T20"]);
});

it("ends no turn when someone already did, during the wait", () => {
  look(20, T20, S6);
  turn = "g 1";
  expect(look(20)).toEqual([]);
  expect([waits, emptied]).toEqual([[1, null], 1]);
  expect(look(5, T20)).toEqual(["T20"]);
  expect(look(10)).toEqual(["takeout"]);
});

it("counts soon when the board is empty, but not after a look or two that missed a dart", () => {
  look(1, S6);
  look(EMPTY_LOOKS - 1);
  look(1, S6);
  look(EMPTY_LOOKS - 1);
  expect(waits).toEqual([1]);
  look(1);
  expect([waits, emptied]).toEqual([[1, null], 1]);
  expect(look(3, D3)).toEqual(["D3"]);
});

it("doesn't wait for print outside the double ring to go away", () => {
  for (let i = 0; i < EMPTY_LOOKS; i++) first.look({ boardFound: true, darts: [LOGO] });
  expect(waits).toEqual([1, null]);
});

it("needs to see the board for it", () => {
  for (let i = 0; i < 20; i++) first.look({ boardFound: false, darts: [] });
  expect(waits).toEqual([1]);
});

it("waits when it starts before the room says whether there is a game, until it hears that there is none", () => {
  turn = null;
  start();
  expect(look(5, T20)).toEqual([]);
  turn = "g 4";
  expect(look(5, T20, S6)).toEqual([]);
  expect(waits).toEqual([1, 2]);
  expect(look(10)).toEqual(["takeout"]);

  turn = null;
  start();
  look(1, T20);
  turn = false;
  expect(look(5, T20)).toEqual(["T20"]);
  expect(waits.at(-1)).toBeNull();
});

it("waits for nothing without a game, and again after each start during one", () => {
  turn = false;
  start();
  expect(waits.at(-1)).toBeNull();
  expect(look(5, T20)).toEqual(["T20"]);
  turn = "g 0";
  start();
  start();
  expect(waits.at(-1)).toBe(3);
  expect(look(5, T20)).toEqual([]);
});

/** A person presses Next: the tracker and this hear it, in that order. */
function next() {
  tracker.visitOver();
  first.visitOver();
}

it("counts after a Next, also when something in the board never goes away, but not what was there", () => {
  expect(look(20, S6)).toEqual([]);
  next();
  expect([waits, emptied]).toEqual([[1, null], 0]);
  expect(look(60, S6)).toEqual([]);
  expect(look(5, S6, T20)).toEqual(["T20"]);
  expect(look(5, S6)).toEqual(["takeout"]);
});

it("goes on waiting after a Next when it has hardly looked, because then it doesn't know what is old", () => {
  first.look({ boardFound: false, darts: [] });
  look(EMPTY_LOOKS - 1, S6);
  next();
  expect(waits).toEqual([1]);
  expect(look(10, S6)).toEqual([]);
  next();
  expect(waits).toEqual([1, null]);
});

it("waits again when that Next is undone, unless it has counted since", () => {
  look(20, S6);
  next();
  tracker.visitBack();
  first.visitBack();
  expect(waits).toEqual([1, null, 1]);
  expect(look(10, S6, T20)).toEqual([]);

  next();
  look(60, S6, T20);
  expect(look(5, S6, T20, D3)).toEqual(["D3"]);
  first.visitBack();
  expect(waits).toEqual([1, null, 1, null]);
});

it("goes on waiting when a weak dart from before drops out of sight, until somebody took it out", () => {
  const weak = { ...S6, confidence: 0.35 };
  look(5, weak);
  // Nobody was in front of the board: it can still be there.
  expect(look(40).filter((e) => e !== "unsure")).toEqual([]);
  expect(waits).toEqual([1]);
  look(3, weak);
  for (let i = 0; i < 8; i++) {
    first.look({ boardFound: false, darts: [] });
    tracker.update({ boardFound: false, darts: [] });
  }
  expect(look(5).filter((e) => e !== "unsure")).toEqual(["takeout"]);
  expect(waits).toEqual([1, null]);
});

it("leaves the turn to people when it has darts in the score and the board is empty: they were taken out", () => {
  scored = 2;
  look(EMPTY_LOOKS - 1);
  expect(lefts).toEqual([]);
  look(1);
  expect([lefts, waits, emptied]).toEqual([["g 0"], [1, null], 1]);
  // Bob throws while it is still Ann's turn, and his darts come out.
  expect(look(10, T20)).toEqual([]);
  expect(look(10)).toEqual([]);
  [turn, scored] = ["g 1", 0];
  look(1);
  expect(lefts).toEqual(["g 0", null]);
  expect(look(5, S6)).toEqual(["S6"]);
});

it("counts all three darts of a turn that had none in the score when it saw the empty board", () => {
  look(EMPTY_LOOKS);
  const out: string[] = [];
  for (const darts of [[T20], [T20, S6], [T20, S6, D3]]) {
    out.push(...look(5, ...darts));
    scored = out.length;
  }
  expect(out).toEqual(["T20", "S6", "D3"]);
  expect(look(10)).toEqual(["takeout"]);
  expect(lefts).toEqual([]);
});

it("also when somebody tapped them in after it started", () => {
  look(EMPTY_LOOKS - 1);
  scored = 1;
  look(1);
  expect(lefts).toEqual(["g 0"]);
});

it("counts as always when the turn ended while it was starting", () => {
  scored = 3;
  look(EMPTY_LOOKS - 1);
  [turn, scored] = ["g 1", 0];
  look(1);
  expect(lefts).toEqual([]);
  expect(look(5, T20)).toEqual(["T20"]);
});

it("lets darts that are still in the board end the turn, also with darts in the score", () => {
  scored = 2;
  expect(look(20, T20, S6)).toEqual([]);
  expect(look(20)).toEqual(["takeout"]);
  expect([lefts, waits]).toEqual([[], [1, null]]);
});

it("also when the page was opened again with those darts in the score", () => {
  scored = 2;
  start();
  expect(look(20, T20, S6)).toEqual([]);
  expect(look(20)).toEqual(["takeout"]);
  expect([lefts, waits]).toEqual([[], [1, 2, null]]);
});

it("doesn't count what it saw at the moment that the turn it left ends", () => {
  scored = 2;
  look(EMPTY_LOOKS);
  expect(lefts).toEqual(["g 0"]);
  [turn, scored] = ["g 1", 0];
  const dart = { type: "dart", dart: { segment: "T20", x: 0, y: -102, confidence: 0.9 } } as const;
  expect([first.passes(dart), first.passes(dart)]).toEqual([false, true]);
  expect(lefts).toEqual(["g 0", null]);
});

it("leaves the turn after the one in which it started, when that has darts in the score as the old ones come out", () => {
  look(EMPTY_LOOKS - 2, T20);
  [turn, scored] = ["g 1", 1];
  expect(look(20)).toEqual([]);
  expect(lefts).toEqual(["g 1"]);
});

it("looks at the board before it knows of a game, but decides after it", () => {
  turn = null;
  start();
  look(20);
  expect(waits).toEqual([1, 2]);
  [turn, scored] = ["g 3", 2];
  expect(look(1)).toEqual([]);
  expect(lefts).toEqual(["g 3"]);
});

it("also when the darts came out before that", () => {
  turn = null;
  start();
  look(10, T20);
  expect(look(20)).toEqual([]);
  [turn, scored] = ["g 3", 2];
  look(EMPTY_LOOKS);
  expect(lefts).toEqual(["g 3"]);
});

it("says nothing of a dart that was set aside while it waits, or in a turn that is left to people", () => {
  const aside = { type: "aside", aside: true } as const;
  expect(first.passes(aside)).toBe(false);
  look(EMPTY_LOOKS);
  expect(first.passes(aside)).toBe(true);
  scored = 1;
  start();
  look(EMPTY_LOOKS);
  expect(lefts).toEqual(["g 0"]);
  expect(first.passes(aside)).toBe(false);
});

it("no longer waits when an undo brings back the turn that it left", () => {
  scored = 1;
  look(EMPTY_LOOKS);
  // The next turn, in which it starts again.
  [turn, scored] = ["g 1", 0];
  start();
  expect(waits).toEqual([1, null, 2]);
  [turn, scored] = ["g 0", 1];
  look(1);
  expect(waits).toEqual([1, null, 2, null]);
  expect(lefts).toEqual(["g 0", null, "g 0"]);
});
