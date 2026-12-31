import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { bullStarts, newBull, newGame } from "@knurl/rules";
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

  it("tracks the room's current game through start, abandon and dismiss", () => {
    let t = 1000;
    const s = new Store(":memory:", () => t++);
    s.createRoom("ABCD");
    expect(s.currentGame("ABCD")).toBeUndefined();
    s.startGame("ABCD", "g1", x01(["Ann", "Bob"]), null);
    s.updateGame("g1", [[]], [[{ segment: "D20" }]], "finished", 0);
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

  describe("while people throw for the bull", () => {
    const bull = newBull({
      ...{ kind: "x01", players: ["Ann", "Bob"], startScore: 501, inMode: "straight", outMode: "double", bull: true },
    });
    let now = 7000;
    const begun = () => {
      now = 7000;
      const s = new Store(":memory:", () => now);
      s.createRoom("ABCD");
      s.startGame("ABCD", "g1", x01(["Ann"]), null);
      return { s, saved: s.startBull("ABCD", "b1", bull, "g1") };
    };

    it("the room has no game, and the one before it is over", () => {
      const { s, saved } = begun();
      expect(s.currentGame("ABCD")).toBeUndefined();
      expect(s.getGame("g1")?.status).toBe("abandoned");
      expect(s.currentBull("ABCD")).toEqual({ id: "b1", log: bull, saved, seenAt: 7000 });
      // Until the last one leaves.
      now = 9000;
      s.leaveBull("ABCD");
      expect(s.currentBull("ABCD")).toMatchObject({ saved, seenAt: 9000 });
    });

    it("only saves a change to what is there", () => {
      const { s, saved } = begun();
      const next = s.updateBull("ABCD", "b1", saved, bullStarts(bull, 1))!;
      expect(s.currentBull("ABCD")?.saved).toBe(next);
      expect(s.updateBull("ABCD", "b1", saved, bull)).toBeNull();
      expect(s.updateBull("ABCD", "b2", next, bull)).toBeNull();
      expect(s.endBull("ABCD", "b1", saved, "g2", x01(["Ann"]))).toBe(false);
      expect(s.getGame("g2")).toBeUndefined();
    });

    it("the game begins once", () => {
      const { s, saved } = begun();
      expect(s.endBull("ABCD", "b1", saved, "g2", x01(["Bob", "Ann"]))).toBe(true);
      expect(s.endBull("ABCD", "b1", saved, "g3", x01(["Bob", "Ann"]))).toBe(false);
      expect(s.currentBull("ABCD")).toBeUndefined();
      expect(s.currentGame("ABCD")?.id).toBe("g2");
    });

    it("a game that a version from before this started in the meantime goes first, also once that is over", () => {
      const { s, saved } = begun();
      s.startGame("ABCD", "g2", x01(["Cas"]), null);
      for (const isOver of [false, true]) {
        if (isOver) s.dismissGame("ABCD", "g2", true);
        expect(s.currentBull("ABCD")).toBeUndefined();
        expect(s.updateBull("ABCD", "b1", saved, bull)).toBeNull();
        expect(s.endBull("ABCD", "b1", saved, "g3", x01(["Ann"]))).toBe(false);
      }
      // And a new one takes its place.
      s.startBull("ABCD", "b2", bull, null);
      expect(s.currentBull("ABCD")?.id).toBe("b2");
    });

    it("it goes with the room, also when a version from before this deletes that", () => {
      const dir = mkdtempSync(join(tmpdir(), "knurl-"));
      dirs.push(dir);
      const path = join(dir, "knurl.db");
      const s = new Store(path);
      s.createRoom("ABCD");
      s.startBull("ABCD", "b1", bull, null);
      s.close();
      const db = new DatabaseSync(path);
      db.exec("PRAGMA foreign_keys = ON; DELETE FROM rooms;");
      expect(db.prepare("SELECT count(*) AS n FROM bulls").get()).toEqual({ n: 0 });
      db.close();
    });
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
