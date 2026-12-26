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

function setup(turn = 4) {
  const aside = new AsideDart();
  aside.event({ type: "aside", aside: true }, { game: "g", turn });
  expect(aside.current()).toEqual({ game: "g", turn });
  return aside;
}

it("stays while the camera counts the next darts, and goes when somebody taps one or the turn has three", () => {
  const a = setup();
  a.received(state(4, ["S5"], seen));
  a.received(state(4, ["S5", "S1"], seen));
  expect(a.current()).not.toBeNull();
  a.received(state(4, ["S5", "S1", "S20"], seen));
  expect(a.current()).toBeNull();
  const tapped = setup();
  tapped.received(state(4, ["S5"], tap));
  expect(tapped.current()).toBeNull();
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

it("goes with the game, with an entered total, and when the board is empty or the camera starts again", () => {
  const goes = [
    (a: AsideDart) => a.received(state(4, [], undefined, "h")),
    (a: AsideDart) => a.received({ type: "state", seq: 1, game: null }),
    (a: AsideDart) =>
      a.received({
        ...state(4, []),
        game: { id: "g", summary: { turnIndex: 4 }, turns: [{ total: 60, darts: 3 }] },
      } as unknown as ServerMessage),
    (a: AsideDart) => a.event({ type: "aside", aside: false }, { game: "g", turn: 4 }),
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
  a.event({ type: "aside", aside: true }, null);
  expect(a.current()).toBeNull();
  const on = setup();
  on.event({ type: "dart", dart: { segment: "S5" } }, { game: "g", turn: 4 });
  on.event({ type: "status", status: "no-board" }, { game: "g", turn: 4 });
  on.received({ type: "pong" });
  expect(on.current()).not.toBeNull();
});
