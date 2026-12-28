import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PROTOCOL_VERSION, type ServerMessage } from "@knurl/protocol";
import { newGame } from "@knurl/rules";
import { afterEach, describe, expect, it } from "vitest";
import { CLOSE, Hub } from "./hub";
import { JoinLimit } from "./join-limit";
import { keyId, KEYS_PER_BOARD, WAITS_MS } from "./matches";
import { Store } from "./store";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const newFile = () => {
  const dir = mkdtempSync(join(tmpdir(), "knurl-"));
  dirs.push(dir);
  return { dir, path: join(dir, "knurl.db") };
};

/** Ann's own room is HOME, and her match with Bob is in MATCH. */
const setup = (path = ":memory:") => {
  const clock = { now: 1000 };
  const store = new Store(path, () => clock.now);
  store.createRoom("HOME");
  const made = store.matches.create("HOME", "MATCH", "Ann's board");
  if (!made || made === "taken") throw new Error("no match");
  return { clock, store, matches: store.matches, ...made };
};
const joined = (path?: string) => {
  const g = setup(path);
  const bob = g.matches.join("MATCH", g.link, "Bob's board");
  if (!bob || typeof bob === "string") throw new Error("not joined");
  return { ...g, bobsKey: bob.key };
};
const game = () =>
  newGame({ kind: "x01", players: ["Ann", "Bob"], startScore: 501, inMode: "straight", outMode: "double" });

describe("the room of a match", () => {
  it("has two boards, and the second one a name once somebody joined", () => {
    const g = setup();
    expect(g.store.roomExists("MATCH")).toBe(true);
    const names = () => g.matches.boards("MATCH")?.map((b) => b.name);
    expect(names()).toEqual(["Ann's board", ""]);
    g.matches.join("MATCH", g.link, "Bob's board");
    expect(names()).toEqual(["Ann's board", "Bob's board"]);
    expect(g.matches.boards("HOME")).toBeNull();
    expect(g.matches.boards("NONE")).toBeNull();
  });

  it("is made once for each home, not for the room of a match, and not for a room that isn't there", () => {
    const g = setup();
    expect(g.matches.create("HOME", "MATCH2", "Ann's board")).toBeNull();
    expect(g.matches.create("MATCH", "MATCH2", "Ann's board")).toBeNull();
    expect(g.matches.create("NONE", "MATCH2", "Ann's board")).toBeNull();
    // Nothing is left of those.
    expect(g.store.roomExists("MATCH2")).toBe(false);
    g.store.createRoom("OTHER");
    expect(g.matches.create("OTHER", "HOME", "Cas' board")).toBe("taken");
    expect(g.matches.openAt("OTHER")).toBeNull();
    g.matches.close("MATCH");
    expect(g.matches.create("HOME", "MATCH2", "Ann's board")).toMatchObject({ link: expect.any(String) as string });
    expect(g.matches.openAt("HOME")).toMatchObject({ room: "MATCH2", home: "HOME", names: ["Ann's board", null] });
  });

  it("closes for good: no key works, nobody joins, and only the link to its games stays", () => {
    const g = joined();
    expect(g.matches.close("MATCH")).toBe(true);
    expect(g.matches.close("MATCH")).toBe(false);
    for (const key of [g.key, g.bobsKey]) expect(g.matches.boardOf("MATCH", key)).toBeUndefined();
    expect(g.matches.addKey("MATCH", 2)).toBeNull();
    expect(g.matches.newLink("MATCH", "Ann's board")).toBeNull();
    expect(g.matches.join("MATCH", g.link, "Bob's board")).toBeNull();
    expect(g.matches.openAt("HOME")).toBeNull();
    expect(g.matches.isLink("MATCH", g.link)).toBe(true);
    // Still a room with two boards: without a key nobody can do anything there.
    expect(g.matches.boards("MATCH")).toHaveLength(2);
  });
});

describe("the key of a board", () => {
  it("is for its own board in its own match, and for nothing else", () => {
    const g = joined();
    g.store.createRoom("HOME2");
    const other = g.matches.create("HOME2", "MATCH2", "Cas' board") as { key: string };
    expect(g.matches.boardOf("MATCH", g.key)).toBe(1);
    expect(g.matches.boardOf("MATCH", g.bobsKey)).toBe(2);
    expect(g.matches.boardOf("MATCH2", g.key)).toBeUndefined();
    expect(g.matches.boardOf("MATCH", other.key)).toBeUndefined();
    expect(g.matches.boardOf("HOME", g.key)).toBeUndefined();
    for (const wrong of ["", "x", g.link, g.key.slice(1), g.key.toUpperCase()])
      expect(g.matches.boardOf("MATCH", wrong)).toBeUndefined();
  });

  it("is another one for each device, 256 bits long, and fits the protocol", () => {
    const g = setup();
    const keys = [g.key, ...[1, 2, 1].map((board) => g.matches.addKey("MATCH", board as 1 | 2)!)];
    expect(new Set([...keys, g.link]).size).toBe(5);
    for (const secret of [...keys, g.link]) expect(Buffer.from(secret, "base64url")).toHaveLength(32);
    expect(keys.map((k) => g.matches.boardOf("MATCH", k))).toEqual([1, 1, 2, 1]);
    for (const key of keys) expect(key).toMatch(/^[\w-]{16,64}$/);
  });

  it("makes way when there are too many at that board", () => {
    const g = joined();
    const add = (n: number) => Array.from({ length: n }, () => g.matches.addKey("MATCH", 1)!);
    const [second] = add(KEYS_PER_BOARD - 1);
    g.clock.now++;
    // The first one is the oldest, but it is in use.
    expect(g.matches.boardOf("MATCH", g.key)).toBe(1);
    const [next] = add(1);
    expect(["key", g.key, second!, next!].map((k) => g.matches.boardOf("MATCH", k))).toEqual([
      ...[undefined, 1, undefined, 1],
    ]);
    expect(g.matches.boardOf("MATCH", g.bobsKey)).toBe(2);
  });

  it("is nowhere in the database, and neither is the link", () => {
    const { dir, path } = newFile();
    const g = joined(path);
    const extra = g.matches.addKey("MATCH", 2)!;
    const files = () => readdirSync(dir).map((f) => readFileSync(join(dir, f)));
    for (const secret of [g.key, g.bobsKey, g.link, extra])
      for (const file of files()) {
        expect(file.includes(secret)).toBe(false);
        expect(file.includes(Buffer.from(secret, "base64url"))).toBe(false);
      }
    // Otherwise this says nothing.
    expect(files().some((f) => f.includes("Bob's board"))).toBe(true);
    g.store.close();
  });
});

describe("the link", () => {
  it("lets one home in, once", () => {
    const g = setup();
    expect(g.matches.join("MATCH", "wrong", "Bob's board")).toBeNull();
    expect(g.matches.join("HOME", g.link, "Bob's board")).toBeNull();
    expect(g.matches.join("MATCH", g.key, "Bob's board")).toBeNull();
    expect(g.matches.join("MATCH", g.link, " ANN'S board ")).toBe("same-name");
    const bob = g.matches.join("MATCH", g.link, "Bob's board") as { key: string };
    expect(g.matches.boardOf("MATCH", bob.key)).toBe(2);
    expect(g.matches.join("MATCH", g.link, "Cas' board")).toBe("joined");
    expect(g.matches.openAt("HOME")?.names).toEqual(["Ann's board", "Bob's board"]);
  });

  it("can be replaced until somebody joined, and then the old one is nothing any more", () => {
    const g = setup();
    const link = g.matches.newLink("MATCH", "Ann's board")!;
    expect(g.matches.join("MATCH", g.link, "Bob's board")).toBeNull();
    expect([g.matches.isLink("MATCH", g.link), g.matches.isLink("MATCH", link)]).toEqual([false, true]);
    expect(g.matches.join("MATCH", link, "Bob's board")).toMatchObject({ key: expect.any(String) as string });
    expect(g.matches.newLink("MATCH", "Ann's board")).toBeNull();
    const over = setup();
    over.matches.close("MATCH");
    expect(over.matches.newLink("MATCH", "Ann's board")).toBeNull();
    // The hash of nothing is no way in where there is no match.
    expect([g.matches.isLink("HOME", ""), g.matches.isLink("NONE", "")]).toEqual([false, false]);
  });
});

describe("how long it stays", () => {
  const idle = (g: ReturnType<typeof setup>, live: string[] = []) => g.store.deleteIdleRooms(5000, new Set(live));

  it("as long as the first home's own room, with its games", () => {
    const g = joined();
    g.store.startGame("MATCH", "g1", game(), null);
    g.clock.now = 10_000;
    g.store.touchRoom("HOME");
    expect(idle(g)).toBe(0);
    expect(g.store.getGame("g1")).toBeDefined();
  });

  it("and that room stays as long as the match is used", () => {
    const g = joined();
    expect(idle(g, ["MATCH"])).toBe(0);
    g.clock.now = 10_000;
    g.store.touchRoom("MATCH");
    expect(idle(g)).toBe(0);
    expect([g.store.roomExists("HOME"), g.store.roomExists("MATCH")]).toEqual([true, true]);
  });

  it("closes when nobody used it, while the first home's own room and its games stay", () => {
    const g = joined();
    g.store.startGame("MATCH", "g1", game(), null);
    g.clock.now = 10_000;
    g.store.touchRoom("HOME");
    expect(idle(g, ["MATCH"])).toBe(0);
    expect(g.matches.boardOf("MATCH", g.bobsKey)).toBe(2);
    expect(idle(g)).toBe(0);
    expect([g.matches.boardOf("MATCH", g.bobsKey), g.matches.openAt("HOME")]).toEqual([undefined, null]);
    expect(g.matches.join("MATCH", g.link, "Cas' board")).toBeNull();
    expect([g.store.getGame("g1")?.id, g.matches.isLink("MATCH", g.link)]).toEqual(["g1", true]);
  });

  it("and then everything goes, also of a match that is over", () => {
    const g = joined();
    g.store.startGame("MATCH", "g1", game(), null);
    g.matches.close("MATCH");
    g.matches.create("HOME", "MATCH2", "Ann's board");
    g.store.createRoom("OTHER");
    g.clock.now = 10_000;
    g.store.touchRoom("OTHER");
    expect(idle(g)).toBe(3);
    expect(["HOME", "MATCH", "MATCH2", "OTHER"].map((r) => g.store.roomExists(r))).toEqual([false, false, false, true]);
    expect(g.store.getGame("g1")).toBeUndefined();
    expect(g.matches.isLink("MATCH", g.link)).toBe(false);
  });
});

describe("with a version from before this", () => {
  /** As that version deletes a room: it doesn't know of matches. */
  const deletes = (path: string, code: string) => {
    const db = new DatabaseSync(path);
    db.exec("PRAGMA foreign_keys = ON;");
    db.prepare("UPDATE rooms SET current_game = NULL WHERE code = ?").run(code);
    db.prepare("DELETE FROM game_players WHERE game_id IN (SELECT id FROM games WHERE room = ?)").run(code);
    db.prepare("DELETE FROM games WHERE room = ?").run(code);
    db.prepare("DELETE FROM rooms WHERE code = ?").run(code);
    const left = db.prepare("SELECT count(*) AS n FROM match_keys").get() as { n: number };
    db.close();
    return left.n;
  };

  it("a room can still be deleted, and what belongs to its match goes along", () => {
    const { path } = newFile();
    const g = joined(path);
    g.store.startGame("MATCH", "g1", game(), null);
    expect(deletes(path, "MATCH")).toBe(0);
    expect([g.store.roomExists("HOME"), g.matches.openAt("HOME")]).toEqual([true, null]);
    g.store.close();
    const other = newFile();
    const h = joined(other.path);
    expect(deletes(other.path, "HOME")).toBe(0);
    // Nobody can do anything there any more, and it goes when nobody has used it for a while.
    expect([h.store.roomExists("MATCH"), h.matches.boardOf("MATCH", h.key)]).toEqual([true, undefined]);
    h.store.close();
  });

  it("a match that is used keeps the first home's own room there too", () => {
    const { path } = newFile();
    const g = joined(path);
    g.clock.now = 10_000;
    g.store.touchRoom("MATCH");
    const db = new DatabaseSync(path);
    expect(db.prepare("SELECT code FROM rooms WHERE last_used_at < ?").all(5000)).toEqual([]);
    db.close();
    g.store.close();
  });

  it("the other server is first, just while somebody joins", () => {
    const joins = (first: (other: Store, link: string) => void) => {
      const { path } = newFile();
      const g = setup(path);
      const other = new Store(path);
      // Between looking and writing it asks what time it is.
      let isAsked = false;
      const slow = new Store(path, () => {
        if (!isAsked) first(other, g.link);
        isAsked = true;
        return 5000;
      });
      const answer = slow.matches.join("MATCH", g.link, "Bob's board");
      expect(isAsked).toBe(true);
      const names = other.matches.openAt("HOME")?.names;
      for (const s of [g.store, other, slow]) s.close();
      return [answer, names?.[1]];
    };
    expect(joins((o, link) => o.matches.join("MATCH", link, "Cas' board"))).toEqual(["joined", "Cas' board"]);
    expect(joins((o) => o.matches.newLink("MATCH", "Ann's board"))).toEqual([null, null]);
    expect(joins((o) => o.matches.close("MATCH"))).toEqual([null, undefined]);
  });

  it("two servers side by side: what one of them changes, the other one knows when a device comes in", () => {
    const { path } = newFile();
    const g = setup(path);
    const other = new Store(path);
    expect(other.matches.boards("MATCH")?.[1]?.name).toBe("");
    const bob = g.matches.join("MATCH", g.link, "Bob's board") as { key: string };
    expect(other.matches.boardOf("MATCH", bob.key)).toBe(2);
    expect(other.matches.boards("MATCH")?.[1]?.name).toBe("Bob's board");
    expect(other.matches.join("MATCH", g.link, "Cas' board")).toBe("joined");
    expect(other.matches.create("HOME", "MATCH2", "Ann's board")).toBeNull();
    other.matches.close("MATCH");
    expect(g.matches.boardOf("MATCH", bob.key)).toBeUndefined();
    other.close();
    g.store.close();
  });
});

describe("coming in with a key", () => {
  const says = (
    ...[g, limit, key, room = "MATCH", address = "1.2.3.4"]: [
      ReturnType<typeof joined>,
      JoinLimit,
      (string | undefined)?,
      string?,
      string?,
    ]
  ) => {
    const hub = new Hub(g.store, { matches: g.matches });
    const inbox: ServerMessage[] = [];
    const closed: number[] = [];
    const conn = { send: (m: unknown) => inbox.push(m as ServerMessage), close: (code: number) => closed.push(code) };
    const s = hub.open(conn, limit.for(address));
    s.message(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "remote", key, moves: true }));
    return { welcome: inbox.find((m) => m.type === "welcome"), closed, inbox, hub, s };
  };

  it("gives a device its board, and with a wrong one it only watches", () => {
    const g = joined();
    const limit = new JoinLimit();
    expect(says(g, limit, g.bobsKey).welcome).toMatchObject({ board: 2 });
    const { welcome, inbox } = says(g, limit, "w".repeat(43));
    expect(welcome).toBeDefined();
    expect(welcome).not.toHaveProperty("board");
    // Whoever comes in hears nothing of the first home's own room.
    expect(JSON.stringify(inbox)).not.toContain("HOME");
  });

  it("the first home waits on, also when the other one came in on another server", () => {
    const g = joined();
    const limit = new JoinLimit();
    g.clock.now += WAITS_MS - 1;
    says(g, limit, g.bobsKey);
    g.clock.now += WAITS_MS - 1;
    // Another server, that doesn't know that he is there.
    const home = () => says(g, limit, undefined, "HOME").inbox.filter((m) => m.type === "match");
    expect(home()).toMatchObject([{ room: "MATCH" }]);
    g.clock.now += 1;
    expect(home()).toEqual([]);
  });

  const start = (follows: string | null = null) => {
    const config = { kind: "x01", players: ["Ann", "Bob"], startScore: 501, boards: [1, 2] };
    return JSON.stringify({ type: "game.start", config, follows });
  };

  it("what a device still sends after the match was closed counts for nothing", () => {
    const g = joined();
    const { hub, s, inbox, closed } = says(g, new JoinLimit(), g.key);
    g.matches.close("MATCH");
    hub.closeMatch("MATCH");
    expect(closed).toEqual([CLOSE.matchOver]);
    const heard = inbox.length;
    s.message(start());
    expect([inbox.length, g.store.currentGame("MATCH")]).toEqual([heard, undefined]);
  });

  it.each([
    ["starts a game", start(), 0],
    ["throws in the one that was on", JSON.stringify({ type: "throw", dart: { segment: "T20" } }), 1],
    ["only says that it is there", JSON.stringify({ type: "ping" }), 0],
  ])("also when it was closed on another server, and a device here %s", (_name, message, games) => {
    const g = joined();
    const { s, closed, hub } = says(g, new JoinLimit(), g.key);
    if (games) s.message(start());
    const before = g.store.currentGame("MATCH")?.log.turns;
    // Another device in the same room, that says nothing now.
    const quiet: number[] = [];
    const tv = hub.open({ send: () => undefined, close: (code) => quiet.push(code) });
    tv.message(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room: "MATCH", role: "scoreboard" }));
    g.matches.close("MATCH");
    s.message(message);
    expect([closed, quiet]).toEqual([[CLOSE.matchOver], [CLOSE.matchOver]]);
    expect(g.store.currentGame("MATCH")?.log.turns).toEqual(before);
  });

  it("after too many wrong ones an address is refused with another wrong one, for a minute, and never with a right one", () => {
    const g = joined();
    const clock = { now: 1_000_000 };
    const limit = new JoinLimit({ now: () => clock.now });
    for (let i = 0; i < 20; i++) expect(says(g, limit, `wrong-key-number-${i}`).closed).toEqual([]);
    const wrong = "another-wrong-key";
    expect(says(g, limit, wrong)).toMatchObject({ welcome: undefined, closed: [CLOSE.later] });
    expect(says(g, limit, g.bobsKey).welcome).toMatchObject({ board: 2 });
    // Without a key anybody can come in to watch, as before.
    expect(says(g, limit).welcome).toBeDefined();
    expect(says(g, limit, wrong, "MATCH", "5.6.7.8").welcome).toBeDefined();
    limit.cleanup();
    clock.now += 59_999;
    expect(says(g, limit, wrong).closed).toEqual([CLOSE.later]);
    clock.now += 1;
    expect(says(g, limit, wrong).welcome).toBeDefined();
  });

  it("also when that address tried too many rooms that aren't there", () => {
    const g = joined();
    const limit = new JoinLimit({ unknownPerMinute: 1 });
    says(g, limit, undefined, "NONE");
    expect(says(g, limit, g.bobsKey).welcome).toMatchObject({ board: 2 });
    const other = new JoinLimit({ unknownPerMinute: 1 });
    says(g, other, undefined, "NONE");
    for (const key of [undefined, "a-key-that-is-wrong"]) expect(says(g, other, key).closed).toEqual([CLOSE.later]);
  });

  it("the devices of a match that is over hear that, however often they come, and hold up nobody", () => {
    const g = joined();
    const keys = Array.from({ length: 8 }, () => g.matches.addKey("MATCH", 1)!);
    g.matches.close("MATCH");
    const next = g.matches.create("HOME", "MATCH2", "Ann's board") as { key: string };
    const limit = new JoinLimit();
    for (let i = 0; i < 5; i++) for (const key of keys) expect(says(g, limit, key).closed).toEqual([CLOSE.matchOver]);
    expect(says(g, limit, next.key, "MATCH2").welcome).toMatchObject({ board: 1 });
    // Nor did those count as wrong ones.
    expect(says(g, limit, "a-key-that-is-wrong", "MATCH2").welcome).toBeDefined();
  });

  it("a right key never counts as a wrong one", () => {
    const g = joined();
    const limit = new JoinLimit();
    for (let i = 0; i < 30; i++) expect(says(g, limit, g.bobsKey).welcome).toMatchObject({ board: 2 });
  });

  it("a key says nothing in a room for one home, and doesn't count as a wrong one there", () => {
    const g = joined();
    const limit = new JoinLimit();
    for (let i = 0; i < 30; i++) expect(says(g, limit, g.key, "HOME").welcome).not.toHaveProperty("board");
    expect(says(g, limit, g.key).welcome).toMatchObject({ board: 1 });
  });
});

describe("the device that the first home let in at the other board", () => {
  it("is one in a match, and its key goes with it", () => {
    const g = joined();
    const guest = g.matches.letIn("MATCH", "remote")!;
    expect([g.matches.letIn("MATCH", "camera"), g.matches.guest("MATCH")]).toEqual([
      null,
      { id: guest.id, role: "remote" },
    ]);
    const whose = () => [guest.key, g.bobsKey, g.key].map((k) => g.matches.isWhose(keyId(k)));
    expect(whose()).toEqual(["guest", "theirs", "theirs"]);
    // Two people can press at the same moment.
    expect([1, 2].map(() => g.matches.takeOut("MATCH", guest.id))).toEqual([true, false]);
    // One that is gone is nobody's, and never one of that board.
    expect([whose(), g.matches.boardOf("MATCH", guest.key)]).toEqual([[undefined, "theirs", "theirs"], undefined]);

    const next = g.matches.letIn("MATCH", "remote")!;
    // The answer was about the one before it.
    expect([g.matches.accept("MATCH", guest.id), g.matches.accept("MATCH", next.id)]).toEqual([false, true]);
    expect([g.matches.guest("MATCH"), g.matches.takeOut("MATCH", next.id)]).toEqual([undefined, false]);
    expect([g.matches.isWhose(keyId(next.key)), g.matches.boardOf("MATCH", next.key)]).toEqual(["theirs", 2]);
    g.matches.letIn("MATCH", "remote");
    g.matches.close("MATCH");
    expect([g.matches.guest("MATCH"), g.matches.letIn("MATCH", "remote")]).toEqual([undefined, null]);
  });

  it("makes no key of the other home go, and none of theirs makes it go", () => {
    const g = joined();
    const add = (n: number) => Array.from({ length: n }, () => g.matches.addKey("MATCH", 2)!);
    const theirs = [g.bobsKey, ...add(KEYS_PER_BOARD - 1)];
    const guest = g.matches.letIn("MATCH", "remote")!;
    expect(new Set(theirs.map((k) => g.matches.boardOf("MATCH", k)))).toEqual(new Set([2]));
    g.clock.now += 1000;
    add(KEYS_PER_BOARD);
    expect([g.bobsKey, guest.key].map((k) => g.matches.boardOf("MATCH", k))).toEqual([undefined, 2]);
  });

  it("a server from before this adds and deletes keys without knowing of it, during an update", () => {
    const g = joined();
    const { key } = g.matches.letIn("MATCH", "remote")!;
    const { db } = g.matches as unknown as { db: DatabaseSync };
    db.prepare("INSERT INTO match_keys (hash, room, board, created_at) VALUES (?, 'MATCH', 2, 1)").run(randomBytes(32));
    expect(g.matches.isWhose(keyId(key))).toBe("guest");
    db.prepare("DELETE FROM match_keys WHERE room = 'MATCH'").run();
    expect([g.matches.guest("MATCH"), g.matches.isWhose(keyId(key))]).toEqual([undefined, undefined]);
  });
});
