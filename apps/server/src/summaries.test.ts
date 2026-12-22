import { engineStats, newGame, takeout, throwDart, type GameLog } from "@knurl/rules";
import { describe, expect, it } from "vitest";
import type { GameRecord } from "./store";
import { GameFactsCache, factsBytes, gameFacts } from "./summaries";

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

  it("keeps about its byte limit too, dropping the least recently used games first", () => {
    const [a, b, c] = ["a", "b", "c"].map((id) => record(id, "finished", 1));
    const one = factsBytes(gameFacts(a!));
    // Room for two games' facts, not three.
    const cache = new GameFactsCache(200, one * 2 + 10);
    cache.get(read(a!));
    cache.get(read(b!));
    expect(cache.size).toBe(2);
    expect(cache.bytes).toBe(one * 2);
    cache.get(read(c!)); // a goes
    expect(cache.size).toBe(2);
    expect(cache.bytes).toBeLessThanOrEqual(one * 2 + 10);
    const mark = engineStats.replays;
    cache.get(read(b!));
    cache.get(read(c!));
    expect(engineStats.replays - mark).toBe(0);
    cache.get(read(a!));
    expect(engineStats.replays - mark).toBe(1);
    // A game bigger than the whole limit is worked out but not kept; a changed game replaces its entry.
    const tiny = new GameFactsCache(200, one - 1);
    tiny.get(read(a!));
    expect(tiny.size).toBe(0);
    cache.get(read({ ...a!, updatedAt: 2 }));
    expect(cache.size).toBe(2);
    expect(cache.bytes).toBeLessThanOrEqual(one * 2 + 10);
  });

  it("estimates at least the measured costs: about 4 KB a player and over 100 bytes a heatmap point", () => {
    let log: GameLog = newGame({
      kind: "x01",
      players: ["Ann"],
      startScore: 501,
      inMode: "straight",
      outMode: "double",
    });
    const bare = factsBytes(gameFacts({ ...record("x", "active", 1), log }));
    expect(bare).toBeGreaterThanOrEqual(1024 + 4096);
    for (let i = 0; i < 3; i++) log = throwDart(log, { segment: "T20", x: 0, y: -100 });
    expect(factsBytes(gameFacts({ ...record("x", "active", 1), log }))).toBeGreaterThanOrEqual(bare + 3 * 100);
  });

  it("estimates well above the size of the facts as JSON, for long games of each kind", () => {
    // The retained heap is larger than the JSON (objects, keys and numbers all cost more in memory): the
    // estimate keeps a wide margin over it, whatever the kind of game.
    const at = (i: number) => ({ x: (i % 17) - 8, y: (i % 13) - 6 });
    const long = (config: Parameters<typeof newGame>[0], turns: number, segment: "S1" | "S20") => {
      let log = newGame(config);
      for (let t = 0; t < turns; t++) {
        try {
          for (let d = 0; d < 3; d++) log = throwDart(log, { segment, ...at(t * 3 + d) });
          log = takeout(log);
        } catch {
          break;
        }
      }
      return gameFacts({ ...record("g", "active", 1), log });
    };
    const games = [
      long({ kind: "cricket", players: ["A", "B", "C", "D"], mode: "standard" }, 300, "S20"),
      long({ kind: "clock", players: ["A"], mode: "any" }, 300, "S20"),
      long(
        { kind: "x01", players: ["A", "B", "C"], startScore: 9999, inMode: "straight", outMode: "double" },
        300,
        "S1",
      ),
      long({ kind: "bobs27", players: ["A", "B"] }, 60, "S1"),
    ];
    for (const f of games) {
      expect(f.stats.some((s) => s.heat.length > 0)).toBe(true);
      expect(factsBytes(f)).toBeGreaterThan(JSON.stringify(f).length * 2);
    }
  });
});
