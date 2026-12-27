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
