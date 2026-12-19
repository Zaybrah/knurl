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

  it("saves and updates games, and finds the room's current game", () => {
    let t = 1000;
    const s = new Store(":memory:", () => t++);
    s.createRoom("ABCD");
    s.createGame("g1", "ABCD", x01(["Ann", "Bob"]));
    s.createGame("g2", "ABCD", x01(["Ann"]));
    s.updateGame("g2", [[{ segment: "T20" }]], "abandoned", null);
    expect(s.currentGame("ABCD")?.id).toBe("g1");
    s.updateGame("g1", [[{ segment: "D20" }]], "finished", 0);
    const g = s.getGame("g1")!;
    expect(g.log.turns).toEqual([[{ segment: "D20" }]]);
    expect(g.status).toBe("finished");
    expect(g.winner).toBe(0);
    expect(s.roomGames("ABCD").map((r) => r.id)).toEqual(["g2", "g1"]);
  });

  it("finds a player's games by name, ignoring case", () => {
    const s = new Store(":memory:");
    s.createRoom("ABCD");
    s.createGame("g1", "ABCD", x01(["Ann", "Bob"]));
    s.createGame("g2", "ABCD", x01(["bob"]));
    expect(
      s
        .playerGames("BOB")
        .map((g) => g.id)
        .sort(),
    ).toEqual(["g1", "g2"]);
    expect(s.playerGames("Ann").map((g) => g.id)).toEqual(["g1"]);
  });

  it("keeps data in a file across restarts and migrates only once", () => {
    const dir = mkdtempSync(join(tmpdir(), "knurl-"));
    dirs.push(dir);
    const path = join(dir, "nested", "knurl.db");
    const a = new Store(path);
    a.createRoom("ABCD");
    a.createGame("g1", "ABCD", x01(["Ann"]));
    a.close();
    const b = new Store(path);
    expect(b.getGame("g1")?.log.config.players).toEqual(["Ann"]);
    expect(b.ping()).toBe(true);
    b.close();
  });
});
