/** Setting up a game in the room of a match: Ann is at board 1, and Bob at board 2. */
import type { GameConfig } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { boardsFor, isSplit, lastBoards, playersOf, rowsFrom, type Row } from "./setupPlayers";

const none = new Map<string, number>();
const names = (...all: string[]): Row[] => all.map((name) => ({ name }));
const its = { average: 40 };
const x01 = (players: string[], boards?: number[]) =>
  ({
    ...{ kind: "x01", players, startScore: 501, inMode: "straight", outMode: "double", legs: 1 },
    ...(boards && { boards }),
  }) as GameConfig;

describe("the board of each player", () => {
  it("is the one where the game is set up for the first one, and the other one for the second", () => {
    expect(boardsFor(names("Ann", "Bob", "Cas"), 1, none)).toEqual([1, 2, 1]);
    expect(boardsFor(names("Bob", "Ann"), 2, none)).toEqual([2, 1]);
    // The computer doesn't count as the second one.
    expect(boardsFor([{ name: "Ann" }, its, { name: "Bob" }], 1, none)).toEqual([1, 1, 2]);
  });

  it("is where that name played last, in the newest game, or as somebody chose it", () => {
    const last = lastBoards([
      { players: ["Bob", "Ann"], config: x01(["Bob", "Ann"], [2, 1]) },
      { players: ["Ann", "Cas"], config: x01(["Ann", "Cas"], [2, 2]) },
      { players: ["Eve"], config: x01(["Eve"]) },
    ]);
    expect([...last]).toEqual([
      ["bob", 2],
      ["ann", 1],
      ["cas", 2],
    ]);
    expect(boardsFor(names(" BOB", "Ann", "Cas", "Eve"), 1, last)).toEqual([2, 1, 2, 1]);
    expect(boardsFor([{ name: "Bob", board: 1 }], 1, last)).toEqual([1]);
    expect(rowsFrom(x01(["Bob", "Ann"], [2, 1]))).toEqual([
      { name: "Bob", board: 2 },
      { name: "Ann", board: 1 },
    ]);
  });
});

describe("the game that starts", () => {
  it("has a board for each player with a name, and none in a room for one home", () => {
    expect(playersOf(names("Ann", " ", "Bob"), true, [1, 1, 2])).toEqual({ players: ["Ann", "Bob"], boards: [1, 2] });
    expect(playersOf(names("Ann", "Bob"), true)).not.toHaveProperty("boards");
  });

  it("has the computer only with everybody at one board, and then at that one", () => {
    const rows = [its, ...names("Bob", "Cas")];
    expect(isSplit(rows, [1, 2, 2])).toBe(false);
    expect(playersOf(rows, true, [1, 2, 2])).toMatchObject({ boards: [2, 2, 2], computer: { player: 0 } });
    expect(isSplit(rows, [1, 1, 2])).toBe(true);
    expect(playersOf(rows, true, [1, 1, 2])).toEqual({ players: ["Bob", "Cas"], boards: [1, 2] });
    // Nobody plays in a row without a name.
    expect(isSplit(names("Ann", ""), [1, 2])).toBe(false);
  });
});
