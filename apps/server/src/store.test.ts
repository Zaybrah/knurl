import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { newGame } from "@knurl/rules";
import { Store } from "./store";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const x01 = (players: string[]) =>
  newGame({ kind: "x01", players, startScore: 501, inMode: "straight", outMode: "double" });

describe("Store", () => {
  it("creates rooms once and finds them", () => {
    const s = new Store(":memory:");
    expect(s.createRoom("ABCD")).toBe(true);
    expect(s.createRoom("ABCD")).toBe(false);
    expect(s.roomExists("ABCD")).toBe(true);
    expect(s.roomExists("ZZZZ")).toBe(false);
  });

  it("saves a turn of the computer only over the game that this server knows", () => {
    const s = new Store(":memory:");
    s.createRoom("ABCD");
    const log = x01(["Ann", "Computer 40"]);
    s.startGame("ABCD", "g1", log, null);
    const one = [[{ segment: "T20" as const }]];
    expect(s.updateGameFrom(log.turns, "g1", one, "active", null)).toBe(true);
    // Another server saved a dart since.
    expect(s.updateGameFrom(log.turns, "g1", [[{ segment: "S1" }]], "active", null)).toBe(false);
    expect(s.getGame("g1")?.log.turns).toEqual(one);
    s.dismissGame("ABCD", "g1", true);
    expect(s.updateGameFrom(one, "g1", [[{ segment: "S1" }]], "active", null)).toBe(false);
    expect(s.getGame("g1")).toMatchObject({ status: "abandoned", log: { turns: one } });
  });

  it("tracks the room's current game through start, abandon and dismiss", () => {
    let t = 1000;
    const s = new Store(":memory:", () => t++);
    s.createRoom("ABCD");
    expect(s.currentGame("ABCD")).toBeUndefined();
    s.startGame("ABCD", "g1", x01(["Ann", "Bob"]), null);
    s.updateGame("g1", [[{ segment: "D20" }]], "finished", 0);
    s.startGame("ABCD", "g2", x01(["Ann"]), null);
    expect(s.currentGame("ABCD")?.id).toBe("g2");
    s.startGame("ABCD", "g3", x01(["Ann"]), "g2");
    expect(s.getGame("g2")?.status).toBe("abandoned");
    s.dismissGame("ABCD", "g3", true);
    expect(s.currentGame("ABCD")).toBeUndefined();
    expect(s.getGame("g3")?.status).toBe("abandoned");
    expect(s.getGame("g1")).toMatchObject({ status: "finished", winner: 0 });
    expect(s.roomGames("ABCD").map((r) => r.id)).toEqual(["g3", "g2", "g1"]);
  });

  it("finds a player's games in one room by name, ignoring case including non-ASCII", () => {
    const s = new Store(":memory:");
    s.createRoom("ABCD");
    s.createRoom("WXYZ");
    s.startGame("ABCD", "g1", x01(["Ömer", "Bob"]), null);
    s.startGame("ABCD", "g2", x01(["ömer"]), null);
    s.startGame("WXYZ", "g3", x01(["Ömer"]), null);
    expect(
      s
        .playerGames("ABCD", "ÖMER")
        .map((g) => g.id)
        .sort(),
    ).toEqual(["g1", "g2"]);
    expect(s.playerGames("WXYZ", "ömer").map((g) => g.id)).toEqual(["g3"]);
    expect(s.playerGames("ABCD", "Ann")).toEqual([]);
  });

  it("deletes idle rooms and their games, except live ones", () => {
    let t = 0;
    const s = new Store(":memory:", () => t);
    s.createRoom("OLD1");
    s.createRoom("OLD2");
    s.startGame("OLD1", "g1", x01(["Ann"]), null);
    t = 10_000;
    s.createRoom("NEW1");
    expect(s.deleteIdleRooms(5_000, new Set(["OLD2"]))).toBe(1);
    expect(s.roomExists("OLD1")).toBe(false);
    expect(s.getGame("g1")).toBeUndefined();
    expect(s.roomExists("OLD2")).toBe(true);
    expect(s.roomExists("NEW1")).toBe(true);
  });

  it("keeps data in a file across restarts and migrates only once", () => {
    const dir = mkdtempSync(join(tmpdir(), "knurl-"));
    dirs.push(dir);
    const path = join(dir, "nested", "knurl.db");
    const a = new Store(path);
    a.createRoom("ABCD");
    a.startGame("ABCD", "g1", x01(["Ann"]), null);
    a.close();
    const b = new Store(path);
    expect(b.currentGame("ABCD")?.log.config.players).toEqual(["Ann"]);
    expect(b.ping()).toBe(true);
    b.close();
  });
});
