import type { ServerMessage } from "@knurl/protocol";
import { expect, it } from "vitest";
import { visitEnds } from "./visitEnds";

const state = (turn: number, type: string, role = "remote", game = "g1", clientId = "c") =>
  ({
    type: "state",
    seq: 1,
    game: { id: game, config: { kind: "x01" }, summary: { turnIndex: turn, currentPlayer: 0 } },
    cause: { command: { type }, by: { clientId, role } },
  }) as unknown as ServerMessage;
const dart = { type: "dart", dart: { segment: "T20" } } as const;

function setUp() {
  const calls: string[] = [];
  const ends = visitEnds();
  ends.follow({ visitOver: () => calls.push("over"), visitBack: () => calls.push("back") });
  ends.received(state(0, "game.start"));
  return { ends, calls: () => calls.splice(0).join() };
}

it("clears the count at a Next or a total on another device, and at Darts out here", () => {
  const { ends, calls } = setUp();
  ends.received(state(0, "throw"));
  expect(calls()).toBe("");
  ends.received(state(1, "takeout"));
  expect(calls()).toBe("over");
  ends.event(dart);
  ends.received(state(2, "visit", "scoreboard"));
  expect(calls()).toBe("over");
  ends.event(dart);
  ends.clear(2);
  // The server's answer to that is not another one.
  ends.received(state(3, "takeout", "camera"));
  expect(calls()).toBe("over");
});

it("says when a person touched the turn that is on, and not for a camera or an earlier turn", () => {
  const calls: string[] = [];
  const ends = visitEnds();
  ends.follow({
    visitOver: () => calls.push("over"),
    visitBack: () => calls.push("back"),
    noDart: () => calls.push("no dart"),
    touched: () => calls.push("touched"),
  });
  const after = (turn: number, command: object, role = "remote", more: object = {}) => {
    const m = state(turn, "", role) as Extract<ServerMessage, { type: "state" }>;
    const game = { ...m.game, turns: [[]] };
    ends.received({ ...m, game, cause: { ...m.cause, command, ...more } } as unknown as ServerMessage);
    return calls.splice(0).join();
  };
  after(3, { type: "game.start" });
  expect(after(3, { type: "throw", source: "manual" })).toBe("touched");
  expect(after(3, { type: "throw", source: "knurl-onnx" }, "camera")).toBe("");
  expect(after(3, { type: "correct", turn: 3 })).toBe("touched");
  expect(after(3, { type: "correct", turn: 2 })).toBe("");
  expect(after(3, { type: "correct", turn: 3, source: "knurl-onnx" }, "camera")).toBe("");
  // Somebody pressed it on the camera's own page.
  expect(after(3, { type: "correct", turn: 3, source: "manual" }, "camera")).toBe("touched");
  expect(after(3, { type: "undo" }, "remote", { noDart: { segment: "S5" } })).toBe("no dart,touched");
  // A total that ends the turn isn't about the next one.
  expect(after(4, { type: "visit" })).toBe("over");
  expect(after(4, { type: "visit" })).toBe("touched");
  expect(after(3, { type: "undo" })).toBe("back,touched");
  expect(after(4, { type: "takeout" })).toBe("over");
});

it("doesn't say so in the turn of the other home", () => {
  const calls: string[] = [];
  const ends = visitEnds();
  ends.follow({ visitOver: () => {}, visitBack: () => {}, touched: () => calls.push("touched") });
  ends.received({ type: "welcome", clientId: "me", board: 1 } as unknown as ServerMessage);
  const after = (player: number) => {
    const m = state(3 + player, "", "remote") as Extract<ServerMessage, { type: "state" }>;
    const summary = { turnIndex: 3 + player, currentPlayer: player };
    const game = { ...m.game, config: { kind: "x01", boards: [1, 2] }, summary };
    const cause = { command: { type: "throw", source: "manual" }, by: { clientId: "c", role: "remote" } };
    ends.received({ ...m, game, cause } as unknown as ServerMessage);
    return calls.splice(0).length;
  };
  after(0);
  expect([after(0), after(1), after(1)]).toEqual([1, 0, 0]);
});

it("leaves the count alone when a camera saw the darts come out, or without knowing who it was", () => {
  const { ends, calls } = setUp();
  ends.received(state(1, "takeout", "camera"));
  // After a lost connection the state comes without a cause.
  ends.received({ ...state(2, "takeout"), cause: undefined } as ServerMessage);
  ends.received(state(0, "takeout", "remote", "g2"));
  expect(calls()).toBe("");
});

it("tells the model about a new game, because what is in the board is from before it", () => {
  const calls: string[] = [];
  const ends = visitEnds();
  ends.follow({
    visitOver: () => calls.push("over"),
    visitBack: () => calls.push("back"),
    newGame: () => calls.push("new game"),
  });
  // The page was opened during this game: nobody has seen anything yet.
  ends.received(state(3, "throw"));
  ends.received(state(4, "takeout"));
  ends.received(state(0, "game.start", "remote", "g2"));
  // Not again after a lost connection, and no undo brings the old darts back.
  ends.received({ ...state(0, "throw", "remote", "g2"), cause: undefined } as ServerMessage);
  ends.received(state(0, "undo", "remote", "g2"));
  expect(calls).toEqual(["over", "new game"]);
  ends.received({ type: "state", seq: 9, game: null } as unknown as ServerMessage);
  ends.received(state(0, "game.start", "remote", "g3"));
  expect(calls).toEqual(["over", "new game", "new game"]);
});

it("and about each round for the bull, and the game after it", () => {
  const calls: string[] = [];
  const ends = visitEnds();
  ends.follow({ visitOver: () => {}, visitBack: () => {}, newGame: () => calls.push("new") });
  const bull = (id: string, round: number) =>
    ends.received({ type: "state", seq: 1, game: null, bull: { id, round } } as unknown as ServerMessage);
  ends.received(state(3, "throw"));
  bull("b1", 0);
  expect(calls.splice(0)).toEqual(["new"]);
  bull("b1", 0);
  expect(calls.splice(0)).toEqual([]);
  bull("b1", 1);
  expect(calls.splice(0)).toEqual(["new"]);
  ends.received(state(0, "game.start", "remote", "g2"));
  expect(calls.splice(0)).toEqual(["new"]);
  // A page that is opened meanwhile has seen nothing yet.
  const late: string[] = [];
  const other = visitEnds();
  other.follow({ visitOver: () => {}, visitBack: () => {}, newGame: () => late.push("new") });
  other.received({ type: "state", seq: 1, game: null, bull: { id: "b1", round: 0 } } as unknown as ServerMessage);
  expect(late).toEqual([]);
});

it("gives the darts back when that is undone, and only then", () => {
  const { ends, calls } = setUp();
  ends.received(state(1, "takeout"));
  ends.received(state(0, "undo"));
  expect(calls()).toBe("over,back");
  // Also when it set a dart aside meanwhile, which counts for nobody.
  ends.received(state(1, "takeout"));
  ends.event({ type: "aside", aside: true });
  ends.received(state(0, "undo"));
  expect(calls()).toBe("over,back");
  // An undo of a dart, with nothing to give back.
  ends.received(state(0, "undo"));
  expect(calls()).toBe("");

  // Two Nexts: the first undo is about a visit without darts.
  ends.received(state(1, "takeout"));
  ends.received(state(2, "takeout"));
  ends.received(state(1, "undo"));
  expect(calls()).toBe("over,over");
  ends.received(state(0, "undo"));
  expect(calls()).toBe("back");

  // The camera has counted a new dart since.
  ends.received(state(1, "takeout"));
  ends.event(dart);
  ends.received(state(0, "undo"));
  expect(calls()).toBe("over");
});

it("clears the count when someone says that the board is empty, and no undo brings that back", () => {
  const { ends, calls } = setUp();
  ends.boardIsEmpty();
  expect(calls()).toBe("over");
  ends.received(state(0, "undo"));
  ends.received(state(1, "takeout"));
  ends.received(state(0, "undo"));
  expect(calls()).toBe("over");
  // After a new dart everything is as before.
  ends.event(dart);
  ends.received(state(1, "takeout"));
  ends.received(state(0, "undo"));
  expect(calls()).toBe("over,back");
});

it("ends the count when the doubt starts just after another camera ended the turn", () => {
  const { ends, calls } = setUp();
  const unsure = (is: boolean) => ends.event({ type: "unsure", unsure: is });
  ends.event(dart);
  ends.received(state(1, "takeout", "camera"));
  expect(calls()).toBe("");
  unsure(true);
  expect(calls()).toBe("over");
  // Undo brings the darts back.
  ends.received(state(0, "undo"));
  expect(calls()).toBe("back");

  // A doubt about a dart of the turn that goes on.
  ends.received(state(1, "takeout", "camera"));
  ends.event(dart);
  unsure(true);
  expect(calls()).toBe("");
  unsure(false);

  // The turn is back.
  ends.received(state(2, "takeout", "camera"));
  ends.received(state(1, "undo"));
  unsure(true);
  expect(calls()).toBe("");
});

it("doesn't take the answer to its own takeout for another camera's", () => {
  const { ends, calls } = setUp();
  ends.received({ type: "welcome", clientId: "me" } as unknown as ServerMessage);
  // The next dart is in before the answer.
  ends.event({ type: "takeout" });
  ends.event(dart);
  ends.received(state(1, "takeout", "camera", "g1", "me"));
  ends.event({ type: "unsure", unsure: true });
  expect(calls()).toBe("");
});

it("ends the count when another camera saw the darts come out and this one doesn't know", () => {
  const { ends, calls } = setUp();
  const unsure = (is: boolean) => ends.event({ type: "unsure", unsure: is });
  ends.event(dart);
  unsure(true);
  ends.received(state(1, "takeout", "camera"));
  expect(calls()).toBe("over");
  // Only that once.
  ends.event(dart);
  ends.received(state(2, "takeout", "camera"));
  expect(calls()).toBe("");
  // It saw its dart again: then it will see it come out too.
  ends.event(dart);
  unsure(true);
  unsure(false);
  ends.received(state(3, "takeout", "camera"));
  expect(calls()).toBe("");
  // Undo brings the darts back.
  ends.event(dart);
  unsure(true);
  ends.received(state(4, "takeout", "camera"));
  ends.received(state(3, "undo"));
  expect(calls()).toBe("over,back");
});

it("begins after a turn that another camera at this board ended, while it waits for an empty board", () => {
  const calls: string[] = [];
  let waits = true;
  const ends = visitEnds();
  ends.follow({
    visitOver: (early) => calls.push(early ? "early" : "over"),
    visitBack: () => calls.push("back"),
    isWaiting: () => waits,
  });
  const by = (turn: number, type: string, clientId: string, camera?: object) => {
    const m = state(turn, type, "camera", "g1", clientId) as Extract<ServerMessage, { type: "state" }>;
    return { ...m, cause: { ...m.cause, by: { ...m.cause!.by, ...(camera && { camera }) } } } as ServerMessage;
  };
  const counts = { status: "watching" };
  ends.received({ type: "welcome", clientId: "me" } as unknown as ServerMessage);
  ends.received(state(0, "game.start"));
  // At the other home: that says nothing about this board.
  ends.received(by(1, "takeout", "theirs"));
  ends.received(by(2, "takeout", "me", counts));
  ends.received(by(2, "throw", "other", counts));
  expect(calls).toEqual([]);
  ends.received(by(3, "takeout", "other", counts));
  expect(calls).toEqual(["over"]);
  ends.received(state(2, "undo"));
  expect(calls).toEqual(["over", "back"]);
  // One that counts sees for itself that the darts are out.
  waits = false;
  ends.received(by(3, "takeout", "other", counts));
  expect(calls).toEqual(["over", "back"]);
});

it("tells which one was never a dart, and how many the visit has left", () => {
  const calls: unknown[] = [];
  const ends = visitEnds();
  ends.follow(
    {
      visitOver: () => calls.push("over"),
      visitBack: () => calls.push("back"),
      noDart: (...args) => calls.push(args),
    },
    { visitOver: () => undefined, visitBack: () => undefined },
  );
  const logo = { segment: "S11", x: -129, y: 1 };
  const without = (turn: number, darts: unknown) => {
    const m = state(turn, "undo") as Extract<ServerMessage, { type: "state" }>;
    const game = { ...m.game, turns: [[], darts] };
    return { ...m, game, cause: { ...m.cause, noDart: logo } } as ServerMessage;
  };
  ends.received(state(0, "game.start"));
  ends.received(state(1, "takeout"));
  ends.received(without(1, [{ segment: "S20" }, { segment: "S5" }]));
  expect(calls).toEqual(["over", [logo, 2]]);
});

/** Ann and the computer, which is player 1. No `type`: the server did it. */
const played = (turn: number, currentPlayer: number, type?: string, legWinner: number | null = null, role = "remote") =>
  ({
    ...(state(turn, type ?? "", role) as object),
    game: {
      ...{ id: "g1", config: { kind: "x01", computer: { player: 1, average: 40 } } },
      summary: { turnIndex: turn, currentPlayer, legWinner, finished: false },
    },
    ...(!type && { cause: undefined }),
  }) as unknown as ServerMessage;

/** `starts`: the camera may see what was there before it started. */
function withComputer(starts = () => false) {
  const calls: string[] = [];
  const ends = visitEnds();
  ends.follow({
    visitOver: (early) => calls.push(early ? "early" : "over"),
    visitBack: () => calls.push("back"),
    isWaiting: starts,
  });
  ends.received(played(0, 0, "game.start"));
  ends.received(played(1, 1, "takeout", null, "camera"));
  return { ends, calls: () => calls.splice(0).join() };
}

it("clears the count when the computer's turn is over, although nobody did that, and says that those darts were early", () => {
  const { ends, calls } = withComputer();
  ends.event({ type: "takeout" });
  ends.received(played(1, 1));
  expect(calls()).toBe("");
  ends.received(played(2, 0));
  expect(calls()).toBe("early");
  // An undo goes back past the whole turn.
  ends.received(played(0, 0, "undo"));
  expect(calls()).toBe("back");
});

it("doesn't call them early when they can be of the turn before, or after more turns than that one", () => {
  const { ends, calls } = withComputer();
  // Another camera ended Ann's turn, and this one hasn't seen the darts come out.
  ends.received(played(2, 0));
  expect(calls()).toBe("over");
  const starts = withComputer(() => true);
  starts.ends.event({ type: "takeout" });
  starts.ends.received(played(2, 0));
  expect(starts.calls()).toBe("over");
  const away = withComputer();
  away.ends.event({ type: "takeout" });
  away.ends.received(played(4, 0));
  expect(away.calls()).toBe("over");
});

it("gives the darts of a Next back when that is undone in the computer's turn", () => {
  const { ends, calls } = withComputer();
  ends.received(played(0, 0, "undo"));
  ends.event(dart);
  ends.received(played(1, 1, "takeout"));
  ends.received(played(1, 1));
  ends.received(played(0, 0, "undo"));
  expect(calls()).toBe("over,back");
});

it("leaves the count alone at Next leg, until a person is up", () => {
  const { ends, calls } = withComputer();
  ends.event({ type: "takeout" });
  ends.received(played(1, 1, undefined, 1));
  ends.clear(1);
  ends.received(played(2, 1, "takeout", null, "camera"));
  expect(calls()).toBe("");
  // Darts out, while it waits for them.
  ends.clear(2);
  expect(calls()).toBe("over");
  ends.received(played(3, 0));
  expect(calls()).toBe("early");
});

/** Ann throws at board 1, where this camera is, and Bob at board 2. No `type`: a turn went over by itself. */
function withBob(boards = [1, 2]) {
  const calls: string[] = [];
  const ends = visitEnds();
  ends.follow({
    visitOver: (early, landing) => calls.push(`${early ? "early" : "over"}${landing ? " landing" : ""}`),
    visitBack: () => calls.push("back"),
    noDart: (d) => calls.push(`no ${d.segment}`),
  });
  const now = (
    turn: number,
    type?: string,
    more: {
      by?: number;
      role?: string;
      clientId?: string;
      source?: string;
      noDart?: object;
      held?: object;
      summary?: object;
    } = {},
  ) => {
    const { by = 1, role = "remote", clientId = "c", source, noDart, summary: how, ...rest } = more;
    const m = state(turn, type ?? "", role, "g1", clientId) as Extract<ServerMessage, { type: "state" }>;
    const summary = { turnIndex: turn, currentPlayer: turn % boards.length, legWinner: null, finished: false, ...how };
    const game = { id: "g1", config: { kind: "x01", boards }, summary, turns: [[], []] };
    const cause = {
      command: { ...m.cause!.command, source },
      by: { ...m.cause!.by, board: by },
      ...(noDart && { noDart }),
    };
    ends.received({ ...m, game, cause: type && cause, ...rest } as unknown as ServerMessage);
  };
  ends.received({ type: "welcome", clientId: "me", board: 1 } as unknown as ServerMessage);
  now(0, "game.start");
  return { ends, now, calls: () => calls.splice(0).join() };
}

it("ends the count when the own turn goes over by itself, and a takeout after that brings nothing back", () => {
  const { ends, now, calls } = withBob();
  ends.event(dart);
  now(0);
  expect(calls()).toBe("");
  now(1);
  expect(calls()).toBe("over");
  // Ann looks at her turn again.
  now(0, "undo");
  expect(calls()).toBe("back");
  now(1);
  ends.event({ type: "takeout" });
  now(0, "undo");
  expect(calls()).toBe("over");
});

it("begins again when the turn of the other home is over, whoever ended it, and says that those darts were early", () => {
  const { ends, now, calls } = withBob();
  now(1);
  ends.event({ type: "takeout" });
  expect(calls()).toBe("over");
  now(1, "throw", { by: 2, role: "camera" });
  expect(calls()).toBe("");
  now(2);
  expect(calls()).toBe("early");
  now(3);
  ends.event({ type: "takeout" });
  calls();
  now(4, "takeout", { by: 2, role: "camera" });
  expect(calls()).toBe("early");
});

it("goes on when the server holds a dart for the turn that begins, and only for that one", () => {
  const { ends, now, calls } = withBob();
  now(1);
  ends.event({ type: "takeout" });
  calls();
  ends.event(dart);
  now(1, undefined, { held: { turn: 2, darts: 1 } });
  now(2);
  expect(calls()).toBe("");
  // Its answer, and the end of that turn.
  now(2, "throw", { role: "camera" });
  now(3);
  expect(calls()).toBe("over");
  ends.event({ type: "takeout" });
  now(3, undefined, { held: { turn: 6, darts: 1 } });
  now(4);
  expect(calls()).toBe("early");
});

it("does nothing between two people at the other board, or two at this one when nobody knows who ended it", () => {
  const away = withBob([1, 2, 2]);
  away.now(1);
  away.ends.event({ type: "takeout" });
  away.calls();
  away.now(2);
  expect(away.calls()).toBe("");
  away.now(3);
  // More turns than one: those darts can be of any of them.
  expect(away.calls()).toBe("early");
});

it("hears of no dart that wasn't one at the other board, and gives the turn back first at its own", () => {
  const { ends, now, calls } = withBob();
  ends.event(dart);
  now(1);
  calls();
  now(1, "undo", { by: 2, noDart: { segment: "T20", x: 1, y: 2 } });
  expect(calls()).toBe("");
  now(0, "undo", { noDart: { segment: "T20", x: 1, y: 2 } });
  expect(calls()).toBe("back,no T20");
});

it("takes the darts back that it called early, only for one of its own that the server counts at once", () => {
  const begun = () => {
    const s = withBob();
    s.now(1);
    s.ends.event({ type: "takeout" });
    s.ends.event(dart);
    s.now(2);
    expect(s.calls()).toBe("over,early");
    return s;
  };
  const mine = { role: "camera", clientId: "me" };
  const own = begun();
  own.now(2, "throw", mine);
  expect(own.calls()).toBe("back");
  own.now(2, "throw", mine);
  expect(own.calls()).toBe("");
  // Of another device, or tapped on this one.
  for (const more of [{}, { ...mine, source: "manual" }]) {
    const other = begun();
    other.now(2, "throw", more);
    expect(other.calls()).toBe("");
  }
  // Also when somebody tapped another one first.
  const later = begun();
  later.now(2, "throw");
  later.now(2, "throw", mine);
  expect(later.calls()).toBe("back");
  // It has counted a new one since.
  const next = begun();
  next.ends.event(dart);
  next.now(2, "throw", mine);
  expect(next.calls()).toBe("");
});

it("takes a dart that is just landing along to the own turn, only from a full turn of the other home", () => {
  const after = (last: object, boards?: number[]) => {
    const s = withBob(boards);
    s.now(1);
    s.ends.event({ type: "takeout" });
    s.now(1, "throw", { by: 2, summary: last });
    s.calls();
    s.now(2, "takeout", { by: 2 });
    return s.calls();
  };
  expect(after({ turnClosed: true })).toBe("early landing");
  expect(after({ turnClosed: false })).toBe("early");
  // Somebody starts the next leg.
  expect(after({ turnClosed: true, legWinner: 1 })).toBe("early");
});

it("moves darts to another turn only just after one of the other home, and never with one board", () => {
  const moves = (boards?: number[]) => {
    const to: number[] = [];
    const ends = visitEnds();
    ends.follow({ visitOver: () => undefined, visitBack: () => undefined, goesOn: (turn) => to.push(turn) });
    ends.received({ type: "welcome", clientId: "me", ...(boards && { board: 1 }) } as unknown as ServerMessage);
    for (const [turn, by] of [
      [0, "me"],
      [1, "c"],
      [2, "me"],
    ] as const) {
      const m = state(turn, "throw", "camera", "g1", by) as Extract<ServerMessage, { type: "state" }>;
      const summary = { turnIndex: turn, currentPlayer: turn % 2, legWinner: null, finished: false };
      const game = { id: "g1", config: { kind: "x01", ...(boards && { boards }) }, summary, turns: [[]] };
      // The turn begins, and then there is a dart in it.
      ends.received({ ...m, game, cause: undefined } as unknown as ServerMessage);
      ends.received({ ...m, game } as unknown as ServerMessage);
    }
    return to;
  };
  expect(moves([1, 2])).toEqual([2]);
  expect(moves()).toEqual([]);
});

it("leaves the visit over when somebody ended it while the answer to its last dart was on its way", () => {
  const mine = { role: "camera", clientId: "me" };
  for (const press of ["Darts out", "The board is empty"]) {
    const { ends, now, calls } = withBob();
    now(1);
    ends.event({ type: "takeout" });
    now(2);
    ends.event(dart);
    calls();
    if (press === "Darts out") ends.clear(2);
    else ends.boardIsEmpty();
    expect(calls(), press).toBe("over");
    now(2, "throw", mine);
    expect(calls(), press).toBe("");
  }
});
