import { engineStats, newGame, takeout, throwDart, type GameLog } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import type { GameRecord } from "./store";
import { GameFactsCache } from "./summaries";

function record(id: string, status: GameRecord["status"], updatedAt: number): GameRecord {
  let log: GameLog = newGame({
    kind: "x01",
    players: ["Ann", "Bob"],
    startScore: 40,
    inMode: "straight",
    outMode: "double",
  });
  log = takeout(throwDart(log, { segment: "S20" }));
  if (status === "finished") log = throwDart(log, { segment: "D20" });
  return { id, room: "ABCD", log, status, winner: status === "finished" ? 1 : null, createdAt: 1, updatedAt };
}

/** The store parses a game's log on every read: a new object each time, so the rules' own cache can't help. */
const read = (r: GameRecord): GameRecord => ({ ...r, log: structuredClone(r.log) });

describe("GameFactsCache", () => {
  it("replays a finished or abandoned game once, and again only after it changed", () => {
    const cache = new GameFactsCache();
    const done = record("g1", "finished", 100);
    const abandoned = record("g2", "abandoned", 5);
    const before = engineStats.replays;
    const first = cache.get(read(done));
    expect(first).toMatchObject({ winner: 1, legsWon: [0, 1], darts: 4 });
    expect(cache.get(read(done))).toBe(first);
    expect(engineStats.replays - before).toBe(1);
    // A later update (an undo after the end) is replayed again.
    cache.get(read({ ...done, updatedAt: 200 }));
    expect(engineStats.replays - before).toBe(2);
    cache.get(read(abandoned));
    cache.get(read(abandoned));
    expect(engineStats.replays - before).toBe(3);
  });

  it("works out a game in progress every time, and keeps at most its limit, least recently used first out", () => {
    const cache = new GameFactsCache(2);
    const live = record("live", "active", 1);
    const before = engineStats.replays;
    cache.get(read(live));
    cache.get(read(live));
    expect(engineStats.replays - before).toBe(2);
    expect(cache.size).toBe(0);
    const [a, b, c] = ["a", "b", "c"].map((id) => record(id, "finished", 1));
    cache.get(read(a!));
    cache.get(read(b!));
    cache.get(read(a!)); // a is now the most recent
    cache.get(read(c!)); // b goes
    const mark = engineStats.replays;
    cache.get(read(a!));
    cache.get(read(c!));
    expect(engineStats.replays - mark).toBe(0);
    cache.get(read(b!));
    expect(engineStats.replays - mark).toBe(1);
  });
});
