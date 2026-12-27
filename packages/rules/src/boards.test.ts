import { expect, it } from "vitest";
import { boardOf, newGame, validateConfig, type GameConfig } from "./index";
import { cricket, x01 } from "./test-helpers";

const refused = (config: GameConfig) => {
  try {
    validateConfig(config);
  } catch (e) {
    return (e as Error).message;
  }
  return null;
};

it("knows at which board a player throws: the only one, unless the config says so", () => {
  const boards = (config: GameConfig) => config.players.map((_, i) => boardOf(config, i));
  expect(boards(x01(["Ann", "Bob"]))).toEqual([1, 1]);
  expect(boards(x01(["Ann", "Bob", "Cas"], { boards: [2, 1, 2] }))).toEqual([2, 1, 2]);
  expect(newGame(x01(["Ann", "Bob"], { boards: [1, 2] })).config.boards).toEqual([1, 2]);
  expect(newGame(x01(["Ann", "Bob"])).config).not.toHaveProperty("boards");
});

it("needs a board for everyone, and has no third one", () => {
  expect(refused(x01(["Ann", "Bob"], { boards: [1, 2] }))).toBeNull();
  expect(refused({ ...cricket(["Ann", "Bob"], "cutthroat"), boards: [2, 1] })).toBeNull();
  for (const boards of [[1], [1, 2, 1], []]) expect(refused(x01(["Ann", "Bob"], { boards }))).toMatch("Each player");
  for (const boards of [
    [1, 3],
    [0, 1],
    [1, 1.5],
  ])
    expect(refused(x01(["Ann", "Bob"], { boards }))).toMatch("A board is 1 to 2");
});

it("has two boards only for people in X01 and Cricket", () => {
  const computer = { player: 1, average: 40 };
  expect(refused(x01(["Ann", "Computer 40", "Bob"], { boards: [1, 1, 2], computer }))).toMatch("Only people");
  const clock = (...boards: number[]): GameConfig => ({ kind: "clock", players: ["Ann", "Bob"], mode: "any", boards });
  expect(refused(clock(1, 2))).toMatch("Only people");
  // At one board, whichever that is, everything goes.
  expect(refused(clock(2, 2))).toBeNull();
  expect(refused(x01(["Ann", "Computer 40"], { boards: [2, 2], computer }))).toBeNull();
});
