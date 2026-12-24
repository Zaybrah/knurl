import type { ServerMessage } from "@knurl/protocol";
import { expect, it } from "vitest";
import { visitEnds } from "./visitEnds";

const state = (turn: number, type: string, role = "remote", game = "g1") =>
  ({
    type: "state",
    seq: 1,
    game: { id: game, summary: { turnIndex: turn } },
    cause: { command: { type }, by: { clientId: "c", role } },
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
  unsure(true);
  unsure(false);
  ends.received(state(3, "takeout", "camera"));
  expect(calls()).toBe("");
  // Undo brings the darts back.
  unsure(true);
  ends.received(state(4, "takeout", "camera"));
  ends.received(state(3, "undo"));
  expect(calls()).toBe("over,back");
});
