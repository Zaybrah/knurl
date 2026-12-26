import { toSnapshot } from "@knurl/protocol";
import { newGame, takeout, throwDart, type Segment, type X01Config } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { askFirst, READ_MS } from "./askFirst";

/** "S20 D20 | S19" with "|" for a Next, from 60 in a match of 2 legs. */
const game = (script: string) => {
  const config: X01Config = {
    ...{ kind: "x01", players: ["Ann", "Bob"], startScore: 60, inMode: "straight", outMode: "double", legs: 2 },
  };
  let log = newGame(config);
  for (const s of script.split(" ")) log = s === "|" ? takeout(log) : throwDart(log, { segment: s as Segment });
  return toSnapshot("g_1", log);
};
const at = (turn: number, index: number) => ({ turn, index });
const ask = (script: string, turn: number, index: number, segment: Segment) =>
  askFirst(game(script), at(turn, index), { segment }, null, 1000)?.text;

describe("a correction that takes darts away", () => {
  it("asks first, and says why they go", () => {
    expect(ask("S20 D20 | S19 S7", 0, 1, "S5")).toBe(
      "Then the leg isn't won, and later darts go. Press it again to do that.",
    );
    expect(ask("S20 S5 S1 | S19 S7", 0, 1, "D20")).toBe(
      "That wins the leg, and the darts after it go. Press it again to do that.",
    );
    expect(ask("S20 S5 S1", 0, 1, "T20")).toBe("That busts, and the darts after it go. Press it again to do that.");
  });

  it("fits on two lines of the smallest remote", () => {
    // As long as the longest hint that stands there already.
    for (const text of [ask("S20 D20 | S19", 0, 1, "S5"), ask("S20 S5 S1", 0, 1, "D20"), ask("S20 S5 S1", 0, 1, "T20")])
      expect(text!.length).toBeLessThanOrEqual(73);
  });

  it("isn't asked about when no dart goes", () => {
    expect(ask("S20 S5 S1 | S19 S7", 0, 1, "S1")).toBeUndefined();
    expect(ask("S20 D20 |", 0, 1, "S5")).toBeUndefined();
    expect(ask("S20 D20 | S19", 0, 1, "D20")).toBeUndefined();
    expect(ask("S20 S5", 0, 1, "D20")).toBeUndefined();
  });

  it("is done when the same answer is pressed again, but not by a double tap", () => {
    const s = game("S20 D20 | S19 S7");
    const first = askFirst(s, at(0, 1), { segment: "S5" }, null, 1000);
    expect(askFirst(s, at(0, 1), { segment: "S5" }, first, 1000 + READ_MS - 1)).toBe(first);
    expect(askFirst(s, at(0, 1), { segment: "S5" }, first, 1000 + READ_MS)).toBeNull();
  });

  it("asks again about another answer or another dart", () => {
    const s = game("S20 D20 | S19 S7");
    const first = askFirst(s, at(0, 1), { segment: "S5" }, null, 1000);
    expect(askFirst(s, at(0, 1), { segment: "S1" }, first, 5000)).toMatchObject({ at: 5000 });
    expect(askFirst(s, at(0, 0), { segment: "S5" }, first, 5000)).toMatchObject({ at: 5000 });
  });

  it("leaves a dart to the server that it doesn't have", () => {
    expect(ask("S20 D20 | S19", 1, 2, "S5")).toBeUndefined();
  });
});
