import { newGame, takeout, throwDart, type GameConfig, type GameLog } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import { summarisePlayer } from "./stats";
import type { GameRecord } from "./store";

const record = (id: string, log: GameLog): GameRecord => ({
  id,
  room: "ABCD",
  log,
  status: "active",
  winner: null,
  createdAt: 1,
  updatedAt: 1,
});

describe("summarisePlayer", () => {
  it("counts practice games as games, but not as X01 or Cricket", () => {
    const play = (config: GameConfig, darts: string[]) =>
      darts.reduce((log, s) => (s === "|" ? takeout(log) : throwDart(log, { segment: s as "S1" })), newGame(config));
    const games = [
      record("c", play({ kind: "clock", players: ["Ann"], mode: "any" }, ["S1", "S2", "S3"])),
      record("b", play({ kind: "bobs27", players: ["Ann"] }, ["D1", "MISS", "MISS"])),
      record("k", play({ kind: "cricket", players: ["Ann", "Bob"], mode: "standard" }, ["T20", "T20", "T20"])),
    ];
    const s = summarisePlayer("ann", games);
    expect(s.games).toBe(3);
    expect(s.x01.games).toBe(0);
    expect(s.cricket).toMatchObject({ games: 1, darts: 3, marks: 9 });
  });
});
