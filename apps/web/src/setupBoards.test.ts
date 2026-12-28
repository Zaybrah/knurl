/** Setting up a game in the room of a match: Ann is at board 1, and Bob at board 2. */
import type { GameConfig } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import {
  boardsFor,
  isPerson,
  isSplit,
  lastBoards,
  pickBoard,
  playersOf,
  rowsFrom,
  settle,
  withRecent,
  type Row,
} from "./setupPlayers";

const none = new Map<string, number>();
const named = (one: string, two: string) => [
  { board: 1, name: one },
  { board: 2, name: two },
];
/** Two boards that are named after nobody who plays. */
const at = (rows: Row[], here: number, more: Partial<Parameters<typeof boardsFor>[1]> = {}) =>
  boardsFor(rows, { here, boards: named("Our board", "The Oche"), last: none, picks: none, ...more });
const names = (...all: string[]): Row[] => all.map((name) => ({ name }));
const its = { average: 40 };
const x01 = (players: string[], boards?: number[]) =>
  ({
    ...{ kind: "x01", players, startScore: 501, inMode: "straight", outMode: "double", legs: 1 },
    ...(boards && { boards }),
  }) as GameConfig;

describe("the board of each player", () => {
  it("is the one where the game is set up for the first one, and the other one for the second", () => {
    expect(at(names("Ann", "Bob", "Cas"), 1)).toEqual([1, 2, 1]);
    expect(at(names("Bob", "Ann"), 2)).toEqual([2, 1]);
    // The computer doesn't count as the second one.
    expect(at([{ name: "Ann" }, its, { name: "Bob" }], 1)).toEqual([1, 1, 2]);
    // Where the first one isn't, also when that one isn't here.
    expect(at(names("Ann", "Bob"), 1, { last: new Map([["ann", 2]]) })).toEqual([2, 1]);
  });

  it("is this one for everybody, as long as the other home hasn't joined", () => {
    const alone = { boards: named("Ann's board", ""), last: new Map([["cas", 2]]), picks: new Map([["ann", 2]]) };
    expect(at(names("Ann", "Cas"), 1, alone)).toEqual([1, 1]);
  });

  it("is the one with that name in it, whoever sets the game up", () => {
    const boards = named("Ann's board", "Bob's board");
    expect(at(names("Ann", "Bob"), 2, { boards })).toEqual([1, 2]);
    expect(at(names("bob", " ANN "), 1, { boards })).toEqual([2, 1]);
    // The second one goes where the first one isn't.
    expect(at(names("Ann", "Cas"), 2, { boards })).toEqual([1, 2]);
    // Only a whole name, and not the end of a word.
    expect(at(names("An", "s"), 2, { boards })).toEqual([2, 1]);
    expect(at(names("Ob", ""), 1, { boards })).toEqual([1, 2]);
    expect(at(names("Jo-Ann"), 2, { boards })).toEqual([2]);
    expect(at(names("Ann"), 1, { boards: named("Joanna", "Joanna and Ann") })).toEqual([2]);
    expect(at(names("S"), 2, { boards: named("Ann's board", "The Oche") })).toEqual([2]);
    // It fits both, so it says nothing.
    expect(at(names("Ann", "Bob"), 2, { boards: named("Ann's board", "Ann's shed") })).toEqual([2, 1]);
    // Where somebody played says more.
    expect(at(names("Ann"), 1, { boards, last: new Map([["ann", 2]]) })).toEqual([2]);
  });

  it("belongs to the name, not to the row that it is typed in", () => {
    const config = x01(["Ann", "Bob"], [1, 2]);
    const last = lastBoards([{ players: config.players, config }]);
    expect(rowsFrom(config)).toEqual(names("Ann", "Bob"));
    expect(at(names("Bob", "Ann"), 1, { last })).toEqual([2, 1]);

    const picked = pickBoard({ name: "Ann" }, 2, none);
    expect(picked.row).toEqual({ name: "Ann" });
    expect(at([picked.row, { name: "Bob" }], 1, { last, picks: picked.picks })).toEqual([2, 2]);
    expect(at(names("Bob", "Ann"), 1, { last, picks: picked.picks })).toEqual([2, 2]);
    expect(at(names("Cas", "Bob"), 1, { last, picks: picked.picks })).toEqual([1, 2]);
  });

  it("stays with a row that has no name yet, for whoever is typed there first", () => {
    const { row, picks } = pickBoard({ name: "Player 1" }, 2, none);
    expect([row, picks.size]).toEqual([{ name: "Player 1", board: 2 }, 0]);
    expect(settle(row, picks)).toEqual({ row, picks });
    const [cas] = withRecent([row], "Cas")!;
    expect(at([cas!], 1)).toEqual([2]);
    // From now on it's Cas' board, and not that of the next name.
    const settled = settle(isPerson(cas!) ? cas : row, picks);
    expect([settled.row, [...settled.picks]]).toEqual([{ name: "Cas" }, [["cas", 2]]]);
    expect(at(names("Eve"), 1, { picks: settled.picks })).toEqual([1]);
  });

  it("is where that name played last, in the newest match", () => {
    const practice = { kind: "clock", players: ["Ann", "Bob"], mode: "any", legs: 1, boards: [2, 2] } as GameConfig;
    const last = lastBoards([
      // There everybody is where it was set up.
      { players: practice.players, config: practice },
      { players: ["Bob", "Ann"], config: x01(["Bob", "Ann"], [2, 1]) },
      { players: ["Ann", "Cas"], config: x01(["Ann", "Cas"], [2, 2]) },
      { players: ["Eve"], config: x01(["Eve"]) },
    ]);
    expect([...last]).toEqual([
      ["bob", 2],
      ["ann", 1],
      ["cas", 2],
    ]);
    expect(at(names(" BOB", "Ann", "Cas", "Eve"), 1, { last })).toEqual([2, 1, 2, 1]);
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
