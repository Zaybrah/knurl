import { describe, expect, it } from "vitest";
import { gameState, newGame, rematchConfig } from "./index";
import { cricket, x01 } from "./test-helpers";

describe("rematch", () => {
  it("keeps every setting and moves the first thrower along one place", () => {
    const config = x01(["Ann", "Bob", "Cas"], { startScore: 301, outMode: "master", legs: 3 });
    const next = rematchConfig(config);
    expect(next).toEqual({ ...config, players: ["Bob", "Cas", "Ann"] });
    expect(gameState(newGame(next)).currentPlayer).toBe(0);
    expect(next.players[0]).toBe("Bob");
    // Two rematches later everyone has started once, and the order is back.
    expect(rematchConfig(rematchConfig(next)).players).toEqual(config.players);
  });

  it("knows who the computer is when everyone moves along", () => {
    const computer = (player: number) => ({ player, average: 60 });
    const config = x01(["Ann", "Computer 60", "Cas"], { computer: computer(1) });
    const next = rematchConfig(config);
    expect(next).toEqual({ ...config, players: ["Computer 60", "Cas", "Ann"], computer: computer(0) });
    expect(rematchConfig(next)).toMatchObject({ players: ["Cas", "Ann", "Computer 60"], computer: computer(2) });
    expect(rematchConfig(rematchConfig(next))).toEqual(config);
  });

  it("keeps everyone at his own board", () => {
    const config = x01(["Ann", "Bob", "Cas"], { boards: [1, 2, 1] });
    const next = rematchConfig(config);
    expect(next).toEqual({ ...config, players: ["Bob", "Cas", "Ann"], boards: [2, 1, 1] });
    expect(rematchConfig(rematchConfig(next))).toEqual(config);
  });

  it("leaves a solo game as it is, and works for Cricket", () => {
    expect(rematchConfig(x01(["Ann"])).players).toEqual(["Ann"]);
    const c = { ...cricket(["Ann", "Bob"], "cutthroat"), legs: 2 };
    expect(rematchConfig(c)).toEqual({ ...c, players: ["Bob", "Ann"] });
  });
});
