import {
  checkoutTargets,
  gameState,
  newGame,
  suggestCheckout,
  takeout,
  throwDart,
  type GameConfig,
  type GameLog,
} from "@knurl/rules";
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

  it("counts no win for a shared top score", () => {
    // Both miss D1 to D5: out on -3 together, a tie.
    let log = newGame({ kind: "bobs27", players: ["Ann", "Bob"] });
    for (let i = 0; i < 10 && !gameState(log).finished; i++) log = takeout(log);
    expect(gameState(log)).toMatchObject({ finished: true, winner: 0 });
    const s = summarisePlayer("Ann", [record("t", log)]);
    expect(s).toMatchObject({ games: 1, wins: 0 });
  });

  it("adds up darts aimed at doubles and lists each game for progress, newest first", () => {
    const play = (config: GameConfig, darts: string[]) =>
      darts.reduce((log, s) => (s === "|" ? takeout(log) : throwDart(log, { segment: s as "S1" })), newGame(config));
    const at = (r: GameRecord, createdAt: number, status: GameRecord["status"] = "finished") => ({
      ...r,
      createdAt,
      status,
    });
    // Newest first, as the store returns them.
    const games = [
      // 100: T20 leaves 40, a miss at D20, then D20 checks out.
      at(
        record(
          "x",
          play({ kind: "x01", players: ["Ann"], startScore: 100, inMode: "straight", outMode: "double" }, [
            "T20",
            "MISS",
            "D20",
          ]),
        ),
        3,
      ),
      // Bob's 27 in progress: its doubles count, its score isn't a result yet.
      at(record("b", play({ kind: "bobs27", players: ["Ann"] }, ["D1", "MISS", "MISS"])), 2, "active"),
      at(record("c", play({ kind: "clock", players: ["Ann"], mode: "doubles" }, ["D1", "S2", "D2"])), 1),
    ];
    const s = summarisePlayer("Ann", games);
    expect(s.doubles).toEqual({
      D20: { attempts: 2, hits: 1 },
      D1: { attempts: 4, hits: 2 },
      D2: { attempts: 2, hits: 1 },
    });
    expect(s.history).toEqual([
      { at: 3, kind: "x01", value: 100, darts: 3 },
      { at: 1, kind: "clock", value: 67, darts: 3 },
    ]);
  });

  it("lists a finished checkout practice game as the share of finishes checked out", () => {
    const config = { kind: "checkout", players: ["Ann"], range: "low", rounds: 2, seed: 9 } as const;
    const [f1, f2] = checkoutTargets({ ...config, players: ["Ann"] });
    let log = newGame({ ...config, players: ["Ann"] });
    for (const d of suggestCheckout(f1!, 3, "double")!) log = throwDart(log, { segment: d });
    log = takeout(log);
    const open = summarisePlayer("Ann", [record("k", log)]);
    expect(open.history).toEqual([]);
    for (let i = 0; i < 3; i++) log = throwDart(log, { segment: "MISS" });
    expect(gameState(log).finished).toBe(true);
    const done = summarisePlayer("Ann", [{ ...record("k", log), status: "finished", createdAt: 5 }]);
    expect(done.history).toEqual([
      { at: 5, kind: "checkout", value: 50, darts: suggestCheckout(f1!, 3, "double")!.length + 3 },
    ]);
    expect(f2).toBeGreaterThan(0);
  });
});
