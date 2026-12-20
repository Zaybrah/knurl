import { describe, expect, it } from "vitest";
import { forgetKeptQueue, keepQueue, keptQueue } from "./keptQueue";
import type { QueuedCommand } from "./pending";

function memory() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}

const at = { game: "g1", turn: 3, darts: 0 };
const throwT20: QueuedCommand = { type: "throw", id: "a", op: "a", dart: { segment: "T20" }, expect: at };
const visit: QueuedCommand = {
  type: "visit",
  id: "b",
  op: "b",
  visit: { total: 60, darts: 3 },
  expect: { ...at, after: "a" },
};
const next: QueuedCommand = { type: "takeout", id: "c", op: "c", expect: { ...at, darts: 3, after: "b" } };

describe("the queue kept across a reload", () => {
  it("comes back in order with what was sent, per room", () => {
    const s = memory();
    keepQueue(
      "abcd12",
      [
        { command: throwT20, sent: true },
        { command: visit, sent: false },
        { command: next, sent: false },
      ],
      s,
    );
    expect(keptQueue("ABCD12", s)).toEqual([
      { command: throwT20, sent: true },
      { command: visit, sent: false },
      { command: next, sent: false },
    ]);
    expect(keptQueue("OTHER1", s)).toEqual([]);
    forgetKeptQueue("ABCD12", s);
    expect(keptQueue("ABCD12", s)).toEqual([]);
  });

  it("keeps nothing for an empty queue, and leaves out anything that isn't a queued command", () => {
    const s = memory();
    keepQueue("ROOM1", [], s);
    expect(s.m.size).toBe(0);
    s.setItem(
      "knurl.queue.ROOM1",
      JSON.stringify([
        { command: { type: "throw", dart: { segment: "T21" }, op: "x", expect: at }, sent: true },
        { command: { type: "throw", dart: { segment: "T20" }, expect: at }, sent: true },
        { command: { type: "undo", op: "y" }, sent: true },
        "junk",
        { command: next, sent: "yes" },
      ]),
    );
    expect(keptQueue("ROOM1", s)).toEqual([{ command: next, sent: false }]);
    s.setItem("knurl.queue.ROOM1", "{not json");
    expect(keptQueue("ROOM1", s)).toEqual([]);
    expect(keptQueue("ROOM1", null)).toEqual([]);
  });
});
