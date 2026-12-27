import { MAX_PLAYERS, type GameConfig } from "@knurl/rules";
import { expect, it } from "vitest";
import {
  averageFrom,
  nextAverage,
  playersOf,
  rowsFrom,
  withComputer,
  withPlayer,
  withRecent,
  type Row,
} from "./setupPlayers";

const x01 = (players: string[], computer?: { player: number; average: number }): GameConfig => ({
  ...{ kind: "x01", players, startScore: 501, inMode: "straight", outMode: "double", legs: 1 },
  ...(computer && { computer }),
});
const names = (...all: string[]): Row[] => all.map((name) => ({ name }));
const its = { average: 40 };

it("begins with two places, or with who played last, also when that was the computer", () => {
  expect(rowsFrom(undefined)).toEqual(names("Player 1", "Player 2"));
  expect(averageFrom(undefined)).toBe(40);
  expect(rowsFrom(x01(["Ann", "Bob"]))).toEqual(names("Ann", "Bob"));
  const last = x01(["Computer 70", "Ann"], { player: 0, average: 70 });
  expect(rowsFrom(last)).toEqual([{ average: 70 }, { name: "Ann" }]);
  expect(averageFrom(last)).toBe(70);
  // Also from Cricket, where no page offers it yet.
  const cricket = { kind: "cricket", players: ["Ann", "Computer 60"], mode: "standard", legs: 1 } as const;
  const withIt = { ...cricket, players: [...cricket.players], computer: { player: 1, average: 60 } };
  expect([rowsFrom(withIt), averageFrom(withIt)]).toEqual([[{ name: "Ann" }, { average: 60 }], 60]);
  // The name says nothing.
  expect(rowsFrom(x01(["Ann", "Computer 40"]))).toEqual(names("Ann", "Computer 40"));
  expect(rowsFrom({ kind: "cricket", players: ["Ann"], mode: "standard", legs: 1 })).toEqual(names("Ann"));
});

it("puts the computer in the first free place, and never in that of the only person", () => {
  expect(withComputer(names("Player 1", "Player 2"), 40)).toEqual([{ name: "Player 1" }, its]);
  expect(withComputer(names("Ann", "Player 2"), 40)).toEqual([{ name: "Ann" }, its]);
  expect(withComputer(names("Ann", " "), 40)).toEqual([{ name: "Ann" }, its]);
  expect(withComputer(names("Ann", "Bob"), 40)).toEqual([...names("Ann", "Bob"), its]);
  expect(withComputer(names("Player 1"), 40)).toEqual([{ name: "Player 1" }, its]);
  // One at most, and only while there is room.
  expect(withComputer([{ name: "Ann" }, its], 40)).toBeNull();
  const full = names(...Array.from({ length: MAX_PLAYERS }, (_, i) => `P${i}`));
  expect(withComputer(full, 40)).toBeNull();
  expect(withComputer([...full.slice(1), { name: "" }], 40)).toBeNull();
  expect(withComputer(full.slice(1), 40)).toHaveLength(MAX_PLAYERS);
});

it("adds people as before, and never in the place of the computer", () => {
  expect(withPlayer(names("Ann"))).toEqual(names("Ann", "Player 2"));
  expect(withPlayer([{ name: "Ann" }, its])).toEqual([{ name: "Ann" }, its, { name: "Player 3" }]);
  expect(withRecent(names("Player 1", "Player 2"), "Bob")).toEqual(names("Bob", "Player 2"));
  expect(withRecent([its, { name: "Ann" }], "Bob")).toEqual([its, ...names("Ann", "Bob")]);
  const full = names(...Array.from({ length: MAX_PLAYERS }, (_, i) => `P${i}`));
  expect([withPlayer(full), withRecent(full, "Bob")]).toEqual([null, null]);
});

it("goes from 20 to 100 in steps of 10", () => {
  expect([nextAverage(40, true), nextAverage(40, false)]).toEqual([50, 30]);
  expect([nextAverage(90, true), nextAverage(100, true)]).toEqual([100, null]);
  expect([nextAverage(30, false), nextAverage(20, false)]).toEqual([20, null]);
  // A level that another program chose.
  expect([nextAverage(95, true), nextAverage(25, false)]).toEqual([100, 20]);
});

it("starts the game with everyone who has a name, and says where the computer is", () => {
  expect(playersOf(names(" Ann ", "", "Bob"), true)).toEqual({ players: ["Ann", "Bob"] });
  const rows = [{ name: "" }, { name: "Ann" }, { average: 60 }];
  expect(playersOf(rows, true)).toEqual({ players: ["Ann", "Computer 60"], computer: { player: 1, average: 60 } });
  // In Cricket and practice it stays out.
  expect(playersOf(rows, false)).toEqual({ players: ["Ann"] });
  // Somebody has to play.
  expect(playersOf([{ name: " " }, its], true)).toBeNull();
  expect(playersOf(names("", ""), true)).toBeNull();
});
