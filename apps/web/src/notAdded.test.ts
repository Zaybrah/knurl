import type { Segment } from "@knurl/rules";
import { expect, it } from "vitest";
import { notAddedAfter, notAddedText, type NotAdded } from "./notAdded";
import type { QueuedCommand } from "./pending";

const at = (game: string) => ({ id: "a", op: "a", expect: { game, turn: 0, darts: 0 } });
const dart = (segment: Segment, waited = true, game = "g") => ({
  command: { type: "throw", dart: { segment }, ...at(game) } as QueuedCommand,
  ...(waited && { waited: true as const }),
});
const next = { command: { type: "takeout", ...at("g") } as QueuedCommand, waited: true as const };

it("remembers the darts that waited for a connection and were refused, until the page has said it", () => {
  const first = notAddedAfter(null, [dart("T20")]);
  expect(first).toEqual({ game: "g", darts: ["T20"] });
  // The answers come one by one.
  expect(notAddedAfter(first, [next, dart("S5"), dart("MISS")])).toEqual({ game: "g", darts: ["T20", "S5", "MISS"] });
});

it("says nothing of a dart that somebody tapped just before, or of only a Next", () => {
  const before: NotAdded = { game: "g", darts: ["T20"] };
  for (const refused of [[], [next], [dart("S5", false)]]) {
    expect(notAddedAfter(null, refused)).toBeNull();
    expect(notAddedAfter(before, refused)).toBe(before);
  }
});

it("keeps the darts of two games apart", () => {
  expect(notAddedAfter({ game: "g", darts: ["T20"] }, [dart("S5", true, "g2")])).toEqual({ game: "g2", darts: ["S5"] });
});

it("names up to three darts, and counts them when there are more", () => {
  expect(notAddedText(["T20"])).toEqual({ status: "Not added", line: "T20. Check the score." });
  expect(notAddedText(["T20", "MISS", "S5"]).line).toBe("T20, Miss, S5. Check the score.");
  expect(notAddedText(["T20", "S5", "S5", "S1"]).line).toBe("4 darts. Check the score.");
});
