import type { ServerMessage } from "@knurl/protocol";
import { expect, it } from "vitest";
import { visitEnds } from "./visitEnds";

const state = (turn: number, type: string, role = "remote", game = "g1", clientId = "c") =>
  ({
    type: "state",
    seq: 1,
    game: { id: game, summary: { turnIndex: turn } },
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

it("gives the darts back when that is undone, and only then", () => {
  const { ends, calls } = setUp();
  ends.received(state(1, "takeout"));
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

it("says which dart someone took back, and nothing else that goes away", () => {
  const gone: unknown[] = [];
  const ends = visitEnds();
  ends.follow({ visitOver: () => undefined, visitBack: () => undefined, takenBack: (d) => gone.push(d) });
  const [t20, s5, tapped] = [
    { segment: "T20", x: 1, y: -103 },
    { segment: "S5", x: -40, y: -130 },
    { segment: "MISS" },
  ];
  const played = (turn: number, type: string, darts: unknown) => {
    const m = state(turn, type) as Extract<ServerMessage, { type: "state" }>;
    return { ...m, game: { ...m.game!, turns: [[], darts] } } as unknown as ServerMessage;
  };
  ends.received(played(0, "throw", [t20, s5]));
  ends.received(played(0, "undo", [t20]));
  expect(gone.splice(0)).toEqual([{ x: -40, y: -130 }]);
  // Without a place there is nothing to look for.
  ends.received(played(0, "throw", [t20, tapped]));
  ends.received(played(0, "undo", [t20]));
  // The turn is over, and that is undone.
  ends.received(played(1, "takeout", []));
  ends.received(played(0, "undo", [t20]));
  ends.received(played(0, "correct", [s5]));
  // A total instead of darts.
  ends.received(played(1, "takeout", []));
  ends.received(played(1, "visit", { total: 60, darts: 3 }));
  ends.received(played(1, "undo", []));
  expect(gone).toEqual([]);
});
