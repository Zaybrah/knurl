import type { ServerMessage } from "@knurl/protocol";
import { expect, it } from "vitest";
import { whatHappened } from "./happened";

const state = (seq: number) => ({ type: "state", seq, game: null }) as ServerMessage;
const welcome = { type: "welcome" } as ServerMessage;

it("is the same as long as nothing happened, and another after each thing that does", () => {
  const h = whatHappened();
  h.received(welcome);
  h.received(state(5));
  h.connected(true, 0);
  const before = h.now();
  h.received({ type: "members", members: [] });
  h.connected(true, 0);
  expect(h.now()).toBe(before);
  // A Next, and an undo of it: the score is the same again.
  h.received(state(6));
  h.received(state(7));
  expect(h.now()).not.toBe(before);
  const then = h.now();
  // A tap that hasn't arrived yet.
  h.connected(true, 1);
  expect(h.now()).not.toBe(then);
});

it("knows nothing without a connection, and doesn't take it for the same afterwards", () => {
  const h = whatHappened();
  h.received(welcome);
  h.received(state(5));
  h.connected(true, 0);
  const before = h.now();
  h.connected(false, 0);
  expect(h.now()).toBeNull();
  h.received(welcome);
  h.received(state(5));
  h.connected(true, 0);
  expect(h.now()).not.toBe(before);
});
