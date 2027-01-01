import { toSnapshot } from "@knurl/protocol";
import { gameState, newGame, suggestCheckout, takeout, throwDart, type Segment, type X01Config } from "@knurl/rules";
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
  it("asks first, and says why they go and what to tap", () => {
    expect(ask("S20 S5 S1 | S19 S7", 0, 1, "D20")).toBe(
      "That's a win, and the darts after it go. Tap D20 again to do that.",
    );
    expect(ask("S20 D20 | S19 S7", 0, 1, "S20")).toBe(
      "Then it's no win any more, and the darts after it go. Tap S20 again to do that.",
    );
    expect(ask("S20 S5 S1", 0, 1, "T20")).toBe("That's a bust, and the darts after it go. Tap T20 again to do that.");
    expect(ask("S20 D20 | S19 S7", 0, 1, "MISS")).toBe(
      "Then it's no win any more, and the darts after it go. Tap Miss again to do that.",
    );
  });
  it("says that it is a bust when somebody else had won the leg already", () => {
    expect(ask("S20 S1 S1 | S20 D20", 0, 0, "T20")).toBe(
      "That's a bust, and the darts after it go. Tap T20 again to do that.",
    );
  });

  it("says who wins when it isn't the one who threw the dart", () => {
    // Bob closes everything and is level on points, once Ann's 20 for points is gone.
    const ask = (bob: string, players = ["Ann", bob]) => {
      let log = newGame({ kind: "cricket", players, mode: "standard", legs: 2 });
      const visits = "T20 S20 MISS | T20 T19 T18 | MISS MISS MISS | T17 T16 T15 | MISS MISS MISS | DB SB S20 | S1";
      for (const s of visits.split(" ")) log = s === "|" ? takeout(log) : throwDart(log, { segment: s as Segment });
      return askFirst(toSnapshot("g", log), at(0, 1), { segment: "MISS" }, null, 1000)!;
    };
    expect(ask("Bob").text).toBe("Then Bob wins, and the darts after it go. Tap Miss again to do that.");
    expect(ask("Bob").onCamera).toEqual({
      ...{ status: "Tap Miss again", line: "Bob wins, and darts after it go.", asks: true },
    });
    expect(ask("Bartholomeus").text).toMatch(/^Then Bartholome… wins, and/);
    expect(ask("Maximilian").text).toMatch(/^Then Maximilian wins, and/);
  });

  it("says so on a camera phone too: somebody who has closed everything can win by a dart of another player", () => {
    const players = ["Bartholomeus", "Ann", "Cas"];
    let log = newGame({ kind: "cricket", players, mode: "cutthroat", legs: 2 });
    const visits = "T20 T19 T18 | T17 | T17 | T16 T15 | S17 | T20 | T17 S20 | T16 | MISS | DB SB | S5 S1";
    for (const s of visits.split(" ")) log = s === "|" ? takeout(log) : throwDart(log, { segment: s as Segment });
    const { turnIndex, currentPlayer } = gameState(log);
    expect(currentPlayer).toBe(1);
    expect(askFirst(toSnapshot("g", log), at(turnIndex, 0), { segment: "T16" }, null, 1000)!.onCamera).toEqual({
      ...{ status: "Tap T16 again", line: "Bartholome… wins, and darts after it go.", asks: true },
    });
  });
  it("says how many darts go when it changes the number that somebody was at", () => {
    const [a, b, double] = suggestCheckout(121, 3, "double")!;
    const from = (after: string) => {
      let log = newGame({ kind: "practice", game: "121", players: ["Ann"] });
      for (const s of `${a} ${b} MISS | ${after}`.split(" "))
        log = s === "|" ? takeout(log) : throwDart(log, { segment: s as Segment });
      return askFirst(toSnapshot("g", log), at(0, 2), { segment: double! }, null, 1000);
    };
    expect(from("S1 S2")).toMatchObject({
      text: `That changes the next number: 2 darts after it go. Tap ${double} again to do that.`,
      onCamera: { line: "The next number changes: 2 darts go." },
    });
    expect(from("S1")?.text).toContain("1 dart after it goes.");
  });

  it("says that it is a checkout when the darts after it in the same turn go", () => {
    let log = newGame({ kind: "practice", game: "121", players: ["Ann"] });
    for (const s of ["T20", "S1", "S20", "|", "S20", "S1", "S1"])
      log = s === "|" ? takeout(log) : throwDart(log, { segment: s as Segment });
    expect(askFirst(toSnapshot("g", log), at(1, 0), { segment: "D20" }, null, 1000)?.text).toBe(
      "That's a checkout, and the darts after it go. Tap D20 again to do that.",
    );
  });

  it("names the button of something that was never a dart", () => {
    expect(askFirst(game("S20 D20 | S19 S7"), at(0, 1), null, null, 1000)?.text).toBe(
      "Then it's no win any more, and the darts after it go. Tap No dart again to do that.",
    );
    // The turn that is on: nothing after it goes.
    expect(askFirst(game("S20 S5 S1"), at(0, 1), null, null, 1000)).toBeNull();
    // Not the same question as about a miss.
    const s = game("S20 D20 | S19 S7");
    const first = askFirst(s, at(0, 1), { segment: "MISS" }, null, 1000);
    expect(askFirst(s, at(0, 1), null, first, 5000)).toMatchObject({ at: 5000 });
  });

  it("never asks about that in the turn that is on, which is all that a camera phone has", () => {
    const thrown: Segment[] = ["S1", "S19", "S20", "D20", "T20", "MISS"];
    let asked = 0;
    for (const a of thrown)
      for (const b of thrown)
        for (const c of thrown)
          for (const startScore of [40, 41, 42, 60, 61, 80, 100]) {
            let log = newGame({
              kind: "x01",
              players: ["Ann"],
              startScore,
              inMode: "straight",
              outMode: "double",
              legs: 1,
            });
            // Until it is won or a bust.
            for (const segment of [a, b, c])
              if (!gameState(log).turnClosed && !gameState(log).finished) log = throwDart(log, { segment });
            const { length } = gameState(log).turns[0]!.darts;
            for (let i = 0; i < length; i++, asked++)
              expect(askFirst(toSnapshot("g", log), at(0, i), null, null, 1000)).toBeNull();
          }
    expect(asked).toBeGreaterThan(2000);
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
