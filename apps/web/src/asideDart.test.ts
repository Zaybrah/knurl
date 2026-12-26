import type { ServerMessage } from "@knurl/protocol";
import { expect, it, vi } from "vitest";
import { AsideDart } from "./asideDart";

/** The game as the server sends it, after this. */
const state = (turnIndex: number, darts: string[], command?: object, id = "g") =>
  ({
    type: "state",
    seq: 1,
    game: { id, summary: { turnIndex }, turns: [darts.map((segment) => ({ segment }))] },
    ...(command && { cause: { command, by: { clientId: "x", role: "remote" } } }),
  }) as unknown as ServerMessage;
const tap = { type: "throw", dart: { segment: "S5" }, source: "manual" };
const seen = { type: "throw", dart: { segment: "S5" }, source: "knurl-onnx" };

const at = (turn: number, darts = 0) => ({ game: "g", turn, darts });
const ASIDE = { type: "aside", aside: true } as const;
const DART = { type: "dart", dart: { segment: "S5" } } as const;

function setup(turn = 4) {
  const aside = new AsideDart();
  aside.event(ASIDE, at(turn));
  expect(aside.current()).toEqual({ game: "g", turn });
  return aside;
}

it("stays while the camera counts the next darts, and goes when the turn has three", () => {
  const a = setup();
  a.event(DART, at(4));
  a.received(state(4, ["S5"], seen));
  a.event(DART, at(4, 1));
  a.received(state(4, ["S5", "S1"], seen));
  expect(a.current()).not.toBeNull();
  a.event(DART, at(4, 2));
  a.received(state(4, ["S5", "S1", "S20"], seen));
  expect(a.current()).toBeNull();
});

it("goes when somebody taps one, also when the server didn't count one of the camera's", () => {
  const a = setup();
  a.received(state(4, ["S5"], tap));
  expect(a.current()).toBeNull();
  const refused = setup();
  refused.event(DART, at(4));
  refused.received(state(4, ["S5"], tap));
  expect(refused.current()).toBeNull();
});

it("isn't there when somebody tapped it before the camera saw it, or another camera counted it", () => {
  const tapped = new AsideDart();
  // Of the turn before, so it says nothing about this one.
  tapped.event(DART, at(3));
  tapped.event(ASIDE, at(4, 1));
  expect(tapped.current()).toBeNull();
  tapped.event(DART, at(4, 1));
  tapped.received(state(4, ["D3", "S5"], seen));
  expect(tapped.current()).toBeNull();

  // After its own darts, but the last one isn't its own.
  const more = new AsideDart();
  more.event(DART, at(4));
  more.event(ASIDE, at(4, 2));
  expect(more.current()).toBeNull();
  more.event(ASIDE, at(4, 1));
  expect(more.current()).not.toBeNull();
  // The other camera's dart comes in a moment later.
  more.received(state(4, ["S5", "D3"], seen));
  expect(more.current()).toBeNull();
});

it("is about the turn after a takeout that the server doesn't know of yet", () => {
  const a = setup();
  // Someone just tapped a dart of the turn before.
  a.received(state(3, ["S5"], tap));
  a.received(state(4, [], { type: "takeout" }));
  expect(a.current()).not.toBeNull();
  a.received(state(5, [], { type: "takeout" }));
  expect(a.current()).toBeNull();
});

it("is forgotten when an undo brings back an earlier turn: it can be of that one", () => {
  const a = setup();
  a.received(state(3, ["T20", "S6"], { type: "undo" }));
  expect(a.current()).toBeNull();
  a.received(state(3, ["T20", "S6", "D3"], tap));
  a.received(state(4, [], { type: "takeout" }));
  expect(a.current()).toBeNull();
  // Not after an undo in this turn.
  const same = setup();
  same.received(state(4, [], { type: "undo" }));
  expect(same.current()).not.toBeNull();
});

it("goes with the game, with an entered total, and when the board is empty or the camera starts again", () => {
  const goes = [
    (a: AsideDart) => a.received(state(4, [], undefined, "h")),
    (a: AsideDart) => a.received({ type: "state", seq: 1, game: null }),
    (a: AsideDart) =>
      a.received({
        ...state(4, []),
        game: { id: "g", summary: { turnIndex: 4 }, turns: [{ total: 60, darts: 3 }] },
      } as unknown as ServerMessage),
    (a: AsideDart) => a.event({ type: "aside", aside: false }, at(4)),
    (a: AsideDart) => a.event({ type: "status", status: "starting" }, null),
  ];
  for (const go of goes) {
    const a = setup();
    const heard = vi.fn();
    a.subscribe(heard);
    go(a);
    expect(a.current()).toBeNull();
    expect(heard).toHaveBeenCalledOnce();
  }
});

it("isn't there without a game, or for other things that the camera says", () => {
  const a = new AsideDart();
  a.event(ASIDE, null);
  expect(a.current()).toBeNull();
  const on = setup();
  on.event(DART, at(4));
  on.event({ type: "status", status: "no-board" }, at(4));
  on.received({ type: "pong" });
  expect(on.current()).not.toBeNull();
});
