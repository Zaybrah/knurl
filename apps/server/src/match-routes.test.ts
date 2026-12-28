/** Making a match between two homes, moving there and back, and stopping, through the app as a page does it. */
import type { AddressInfo } from "node:net";
import { PROTOCOL_VERSION, type ServerMessage } from "@knurl/protocol";
import { newGame, throwDart } from "@knurl/rules";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { buildApp } from "./app";
import { CLOSE } from "./hub";
import { WAITS_MS } from "./matches";
import { Store } from "./store";

const HOUR = 60 * 60_000;
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

const x01 = { kind: "x01", players: ["Ann", "Bob"], startScore: 501 } as const;

async function setup(options: Partial<Parameters<typeof buildApp>[0]> = {}) {
  const clock = { now: 1_000_000 };
  const store = new Store(":memory:", () => clock.now);
  const app = await buildApp({ store, twoHomes: true, ...options });
  await app.ready();
  cleanup.push(async () => {
    await app.close();
    store.close();
  });
  const ask = async (path: string, payload: object) => {
    const res = await app.inject({ method: "POST", url: `/api/matches${path}`, payload });
    return { status: res.statusCode, body: res.body ? res.json<Record<string, unknown>>() : null };
  };
  const make = async (home: string, name = "Ann's board") => {
    const { status, body } = await ask("", { home, name });
    expect(status).toBe(201);
    return body as { room: string; key: string; link: string };
  };
  /** A page: `moves` when it knows about matches. */
  const device = async (room: string, hello: { key?: string; moves?: boolean; role?: string } = { moves: true }) => {
    const ws = await app.injectWS("/ws");
    const inbox: ServerMessage[] = [];
    let closed: number | null = null;
    ws.on("message", (data: Buffer) => inbox.push(JSON.parse(data.toString()) as ServerMessage));
    ws.on("close", (code: number) => (closed = code));
    cleanup.push(() => ws.terminate());
    const send = (m: object) => ws.send(JSON.stringify(m));
    /** Everything that the server had to say by now. */
    const all = async () => {
      const pongs = () => inbox.filter((m) => m.type === "pong").length;
      const before = pongs();
      send({ type: "ping" });
      for (let i = 0; i < 200 && pongs() === before && closed === null; i++) await new Promise((r) => setTimeout(r, 2));
      return inbox;
    };
    send({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "remote", ...hello });
    await all();
    return {
      inbox,
      send,
      all,
      closed: () => closed,
      leave: () => ws.terminate(),
      /** Where it was sent, each time. */
      sentTo: async () => (await all()).filter((m) => m.type === "match"),
      errors: async () => (await all()).filter((m) => m.type === "error").map((m) => m.message),
    };
  };
  store.createRoom("HOME");
  /** A match that both homes are in. */
  const both = async () => {
    const ann = await make("HOME");
    const { body } = await ask("/join", { room: ann.room, link: ann.link, name: "Bob's board" });
    return { ...ann, bobsKey: (body as { key: string }).key };
  };
  return { clock, store, app, ask, make, device, both };
}

describe("making a match", () => {
  it("moves the devices of that home, each with a key of its own", async () => {
    const g = await setup();
    const [phone, tv] = [await g.device("HOME"), await g.device("HOME")];
    const { room, key } = await g.make("HOME");
    const [[one], [two]] = [await phone.sentTo(), await tv.sentTo()] as [ServerMessage[], ServerMessage[]];
    expect([one, two]).toMatchObject([
      { type: "match", room },
      { type: "match", room },
    ]);
    const keys = [key, ...[one, two].map((m) => (m as { key: string }).key)];
    expect(new Set(keys).size).toBe(3);
    for (const k of keys) {
      const there = await g.device(room, { key: k, moves: true });
      expect(there.inbox[0]).toMatchObject({ type: "welcome", board: 1 });
      expect(await there.sentTo()).toEqual([]);
    }
  });

  it("sends on whoever comes to the own room later, and a page that doesn't know about matches stays", async () => {
    const g = await setup();
    const old = await g.device("HOME", {});
    const { room } = await g.make("HOME");
    expect(await (await g.device("HOME")).sentTo()).toMatchObject([{ room }]);
    // Halfway through the move the connection was gone: it hears it again.
    expect(await (await g.device("HOME")).sentTo()).toMatchObject([{ room }]);
    expect(await old.sentTo()).toEqual([]);
    old.send({ type: "game.start", config: x01 });
    expect(await old.errors()).toEqual(["This room is playing from two homes. Reload this page."]);
  });

  it("only between games, for a room that is there, and with a name", async () => {
    const g = await setup();
    g.store.startGame("HOME", "g1", newGame({ ...x01, players: [...x01.players] } as never), null);
    expect(await g.ask("", { home: "HOME", name: "Ann" })).toMatchObject({ status: 409, body: { reason: "playing" } });
    g.store.dismissGame("HOME", "g1", true);
    expect((await g.ask("", { home: "NONE", name: "Ann" })).status).toBe(404);
    for (const name of ["", "  ", "x".repeat(21), undefined])
      expect((await g.ask("", { home: "HOME", name })).status).toBe(400);
    const { room } = await g.make("HOME");
    expect(await g.ask("", { home: room, name: "Ann" })).toMatchObject({ status: 409, body: { reason: "not-here" } });
  });

  it("again before anybody joined gives a new link in the same room, and after that nothing", async () => {
    const g = await setup();
    const first = await g.make("HOME");
    const second = await g.make("HOME", "Gerrit's board");
    expect(second.room).toBe(first.room);
    expect((await g.ask("/look", { room: first.room, link: first.link })).status).toBe(404);
    expect(await g.ask("/look", { room: second.room, link: second.link })).toEqual({
      status: 200,
      body: { name: "Gerrit's board", joined: false, closed: false },
    });
    await g.ask("/join", { room: second.room, link: second.link, name: "Bob's board" });
    expect(await g.ask("", { home: "HOME", name: "Ann" })).toMatchObject({ status: 409, body: { reason: "joined" } });
  });

  it("again after going home brings that home to the match, where the new name shows", async () => {
    const g = await setup();
    const { room, key } = await g.make("HOME");
    const tv = await g.device(room, { key, moves: true });
    const phone = await g.device("HOME");
    await g.ask("/home", { room, key });
    expect(await (await g.device("HOME")).sentTo()).toEqual([]);
    await g.make("HOME", "Gerrit's board");
    expect(await phone.sentTo()).toMatchObject([{ room }, { room }]);
    const names = (await tv.all()).flatMap((m) => (m.type === "members" ? [m.boards![0]!.name] : []));
    expect(names).toEqual(["Ann's board", "Gerrit's board"]);
  });

  it("isn't there unless the server has it on", async () => {
    const g = await setup({ twoHomes: false });
    for (const path of ["", "/look", "/own", "/at"])
      expect(await g.ask(path, { home: "HOME", name: "Ann" }), path).toMatchObject({
        status: 404,
        body: { reason: "off" },
      });
    const phone = await g.device("HOME");
    phone.send({ type: "game.start", config: x01 });
    expect(await phone.errors()).toEqual([]);
  });
});

describe("joining", () => {
  it("gives the first one a key, and everybody in the room hears the name", async () => {
    const g = await setup();
    const { room, key, link } = await g.make("HOME");
    const ann = await g.device(room, { key, moves: true });
    const { status, body } = await g.ask("/join", { room, link, name: " Bob's board " });
    expect(status).toBe(200);
    const bob = await g.device(room, { key: (body as { key: string }).key, moves: true });
    expect(bob.inbox[0]).toMatchObject({ type: "welcome", board: 2 });
    const members = (await ann.all()).filter((m) => m.type === "members");
    expect(members.map((m) => m.boards?.[1]?.name)).toEqual(["", "Bob's board", "Bob's board"]);
    expect(await g.ask("/join", { room, link, name: "Cas' board" })).toMatchObject({
      ...{ status: 409, body: { reason: "joined" } },
    });
  });

  it("after that the link lets nobody in: it only says whose match it is, so it can be sent again", async () => {
    const g = await setup();
    const { room, link } = await g.both();
    expect((await g.ask("/look", { room, link })).body).toEqual({
      ...{ name: "Ann's board", other: "Bob's board", joined: true, closed: false },
    });
    expect(await g.ask("/join", { room, link, name: "Cas' board" })).toMatchObject({ body: { reason: "joined" } });
    // It's no key of a board either.
    for (const path of ["/at", "/out", "/home", "/stop"])
      expect((await g.ask(path, { room, key: link, guest: "it" })).status, path).toBe(404);
    const stranger = await g.device(room, { key: link, moves: true });
    expect(stranger.inbox[0]).not.toHaveProperty("board");
    stranger.send({ type: "game.start", config: { ...x01, boards: [1, 2] }, follows: null });
    expect(await stranger.errors()).toEqual(["This device isn't at a board yet"]);
    expect(await stranger.sentTo()).toEqual([]);
  });

  it("before that, nobody can play at the other board, and the first home can play at its own", async () => {
    const g = await setup();
    const { room, key, link } = await g.make("HOME");
    const ann = await g.device(room, { key, moves: true });
    const start = (boards: number[]) => ann.send({ type: "game.start", config: { ...x01, boards }, follows: null });
    start([1, 2]);
    expect(await ann.errors()).toEqual(["Nobody has joined at the other board yet"]);
    expect(g.store.currentGame(room)).toBeFalsy();
    await g.ask("/join", { room, link, name: "Bob's board" });
    start([1, 2]);
    expect(await ann.errors()).toHaveLength(1);

    const alone = await setup();
    const own = await alone.make("HOME");
    const phone = await alone.device(own.room, { key: own.key, moves: true });
    phone.send({ type: "game.start", config: { ...x01, boards: [1, 1] }, follows: null });
    expect(await phone.errors()).toEqual([]);
  });

  it("not with the name of the other board, a wrong link, or after it was stopped", async () => {
    const g = await setup();
    const { room, key, link } = await g.make("HOME");
    const join = (more: object) => g.ask("/join", { room, link, name: "Bob's board", ...more });
    expect(await join({ name: "ann's BOARD" })).toMatchObject({ status: 409, body: { reason: "same-name" } });
    expect(await join({ link: key })).toEqual({ status: 404, body: { error: "No such match" } });
    expect(await join({ room: "HOME" })).toEqual({ status: 404, body: { error: "No such match" } });
    await g.ask("/stop", { room, key });
    expect(await join({})).toMatchObject({ status: 410, body: { reason: "closed" } });
    expect((await g.ask("/look", { room, link })).body).toEqual({ name: "Ann's board", joined: false, closed: true });
  });

  it("closes the match that this home was waiting in itself, but not one that somebody joined", async () => {
    const g = await setup();
    for (const home of ["BOBS", "CASS"]) g.store.createRoom(home);
    const bobs = await g.make("BOBS", "Bob's board");
    const waiting = await g.device(bobs.room, { key: bobs.key, moves: true });
    const { room, link } = await g.make("HOME");
    const leaves = { room: bobs.room, key: bobs.key };
    // Only with a key of that match: everybody who has a link could close any other one.
    const other = await g.make("CASS", "Cas' board");
    const strange = { room: other.room, link: other.link, name: "Dan's board", leaves: { ...leaves, key: other.key } };
    expect((await g.ask("/join", strange)).status).toBe(200);
    expect((await g.ask("/look", { room: bobs.room, link: bobs.link })).body).toMatchObject({ closed: false });
    await waiting.all();
    expect(waiting.closed()).toBeNull();
    expect((await g.ask("/join", { room, link, name: "Bob's board", leaves })).status).toBe(200);
    await waiting.all();
    expect(waiting.closed()).toBe(CLOSE.matchOver);
    expect((await g.ask("/look", { room: bobs.room, link: bobs.link })).body).toMatchObject({ closed: true });

    g.store.createRoom("EVES");
    const eves = await g.make("EVES", "Eve's board");
    const also = { room: eves.room, link: eves.link, name: "Cas' board", leaves: { room: other.room, key: other.key } };
    expect((await g.ask("/join", also)).status).toBe(200);
    expect((await g.ask("/look", { room: other.room, link: other.link })).body).toMatchObject({ closed: false });
  });
});

describe("playing at home again", () => {
  it("sends the first home back without saying where, and the match waits", async () => {
    const g = await setup();
    const { room, key, bobsKey } = await g.both();
    const [ann, bob] = [
      await g.device(room, { key, moves: true }),
      await g.device(room, { key: bobsKey, moves: true }),
    ];
    expect(await g.ask("/home", { room, key })).toEqual({ status: 204, body: null });
    expect(await ann.sentTo()).toEqual([{ type: "match" }]);
    expect(await bob.sentTo()).toEqual([]);
    // One that slept hears it when it comes back.
    expect(await (await g.device(room, { key, moves: true })).sentTo()).toEqual([{ type: "match" }]);
    const home = await g.device("HOME");
    expect(await home.sentTo()).toEqual([]);
    home.send({ type: "game.start", config: x01 });
    expect(await home.errors()).toEqual([]);
    // Not while they play there.
    expect(await g.ask("/back", { home: "HOME" })).toMatchObject({ status: 409, body: { reason: "playing" } });
    g.store.dismissGame("HOME", g.store.currentGame("HOME")!.id, true);
    expect((await g.ask("/back", { home: "HOME" })).status).toBe(204);
    expect(await home.sentTo()).toMatchObject([{ type: "match", room }]);
    expect((await g.ask("/back", { home: "NONE" })).status).toBe(404);
  });

  it("also reaches a phone that hasn't said yet at which board it is, and never one of the other home", async () => {
    const g = await setup();
    const { room, key, bobsKey } = await g.both();
    const [phone, bob] = [await g.device(room), await g.device(room, { key: bobsKey, moves: true })];
    expect(await phone.sentTo()).toEqual([]);
    await g.ask("/home", { room, key });
    expect([await phone.sentTo(), await bob.sentTo()]).toEqual([[{ type: "match" }], []]);
    // One that slept hears it when it comes in again.
    expect(await (await g.device(room)).sentTo()).toEqual([{ type: "match" }]);
    // An old page can't go anywhere.
    expect(await (await g.device(room, {})).sentTo()).toEqual([]);
  });

  it("only the home that made the match can do it, with its key, and between games", async () => {
    const g = await setup();
    const { room, key, bobsKey } = await g.both();
    expect((await g.ask("/home", { room, key: bobsKey })).status).toBe(403);
    expect((await g.ask("/home", { room, key: "w".repeat(43) })).status).toBe(404);
    const ann = await g.device(room, { key, moves: true });
    ann.send({ type: "game.start", config: { ...x01, boards: [1, 2] }, follows: null });
    expect(await ann.errors()).toEqual([]);
    for (const path of ["/home", "/stop"])
      expect(await g.ask(path, { room, key })).toMatchObject({ status: 409, body: { reason: "playing" } });
  });

  it("a TV that stays in the empty room hears it too, and going back begins the 12 hours again", async () => {
    const g = await setup();
    const { room, key } = await g.both();
    const tv = await g.device(room, { key, moves: true });
    g.clock.now += WAITS_MS - 1;
    expect(await tv.sentTo()).toEqual([]);
    g.clock.now += 1;
    expect(await tv.sentTo()).toEqual([{ type: "match" }]);
    // Said once.
    expect(await tv.sentTo()).toHaveLength(1);
    const home = await g.device("HOME");
    expect(await home.sentTo()).toEqual([]);
    expect((await g.ask("/back", { home: "HOME" })).status).toBe(204);
    expect(await (await g.device("HOME")).sentTo()).toMatchObject([{ room }]);
    g.clock.now += WAITS_MS - 1;
    expect(await (await g.device("HOME")).sentTo()).toMatchObject([{ room }]);
  });

  it("tells a device of the first home that stayed in the match when the others are back, without a key", async () => {
    const g = await setup();
    const { room, key, bobsKey } = await g.both();
    const [phone, bob] = [
      await g.device(room, { key, moves: true }),
      await g.device(room, { key: bobsKey, moves: true }),
    ];
    const [nobody, old] = [await g.device(room), await g.device(room, { key })];
    await g.ask("/home", { room, key });
    expect(await phone.sentTo()).toEqual([{ type: "match" }]);
    await g.ask("/back", { home: "HOME" });
    expect(await phone.sentTo()).toEqual([{ type: "match" }, { type: "match", room }]);
    // Nobody at the other board hears that the first home went or came. One without a board can be from there.
    expect(await bob.sentTo()).toEqual([]);
    expect(await nobody.sentTo()).toEqual([{ type: "match" }]);
    // A page that doesn't know about it.
    expect(await old.sentTo()).toEqual([]);

    // Also when they go there with a new link.
    const next = await setup();
    const made = await next.make("HOME");
    const tv = await next.device(made.room, { key: made.key, moves: true });
    await next.ask("/home", { room: made.room, key: made.key });
    await next.make("HOME");
    expect(await tv.sentTo()).toEqual([{ type: "match" }, { type: "match", room: made.room }]);
  });

  it("by itself when nobody of the other home was there for 12 hours", async () => {
    const g = await setup();
    const { room, bobsKey, link } = await g.both();
    g.clock.now += WAITS_MS - 1;
    expect(await (await g.device("HOME")).sentTo()).toMatchObject([{ room }]);
    // Bob comes along for a moment, so it begins again when he leaves.
    const bob = await g.device(room, { key: bobsKey, moves: true });
    g.clock.now += 20 * HOUR;
    expect(await (await g.device("HOME")).sentTo()).toMatchObject([{ room }]);
    bob.leave();
    await new Promise((r) => setTimeout(r, 30));
    g.clock.now += WAITS_MS - 1;
    expect(await (await g.device("HOME")).sentTo()).toMatchObject([{ room }]);
    g.clock.now += 1;
    const home = await g.device("HOME");
    expect(await home.sentTo()).toEqual([]);
    // The first one there hears at once that it still waits.
    const lists = home.inbox.filter((m) => m.type === "members");
    expect(lists[0]).toMatchObject({ waiting: { name: "Bob's board", connected: false } });
    // When Bob comes back that evening, nobody at Ann's is pulled out of a game.
    await g.device(room, { key: bobsKey, moves: true });
    expect(await (await g.device("HOME")).sentTo()).toEqual([]);
    expect((await g.ask("/look", { room, link })).body).toMatchObject({ closed: false });
    expect((await g.ask("/back", { home: "HOME" })).status).toBe(204);
    expect(await home.sentTo()).toMatchObject([{ room }]);
  });
});

describe("what a page hears about the match", () => {
  it("at a board: who plays, whether a game is on, and whether it may only throw", async () => {
    const g = await setup();
    const { room, key, link } = await g.make("HOME");
    const at = async (k: string) => (await g.ask("/at", { room, key: k })).body;
    expect(await at(key)).toEqual({ board: 1, names: ["Ann's board", null], playing: false });
    expect((await g.ask("/look", { room, link })).body).not.toHaveProperty("other");
    const { body } = await g.ask("/join", { room, link, name: "Bob's board" });
    const names = ["Ann's board", "Bob's board"];
    expect((await g.ask("/look", { room, link })).body).toMatchObject({ name: names[0], other: names[1] });
    const ann = await g.device(room, { key, moves: true });
    ann.send({ type: "game.start", config: { ...x01, boards: [1, 2] }, follows: null });
    await ann.all();
    expect(await at((body as { key: string }).key)).toEqual({ board: 2, names, playing: true });
    const guest = g.store.matches.letIn(room, "remote")!;
    expect(await at(guest.key)).toEqual({ board: 2, names, playing: true, guest: true });
    expect((await g.ask("/at", { room, key: "w".repeat(43) })).status).toBe(404);
  });

  it("in the own room: that a link waits, who joined and whether they are there, at once", async () => {
    const g = await setup();
    const { room, key, link } = await g.make("HOME");
    const waiting = (d: Awaited<ReturnType<typeof g.device>>) => {
      const last = d.inbox.filter((m) => m.type === "members").at(-1);
      return last?.type === "members" ? last.waiting : "nothing";
    };
    // It is away, so its old page hears nothing of it.
    expect(waiting(await g.device("HOME", {}))).toBeUndefined();
    await g.ask("/home", { room, key });
    const ann = await g.device("HOME");
    expect(waiting(ann)).toEqual({ connected: false });

    const { body } = await g.ask("/join", { room, link, name: "Bob's board" });
    await ann.all();
    expect(waiting(ann)).toEqual({ name: "Bob's board", connected: false });
    // One that this home let in itself is nobody of the other one.
    const guest = g.store.matches.letIn(room, "remote")!;
    const letIn = await g.device(room, { key: guest.key, moves: true });
    await ann.all();
    expect(waiting(ann)).toMatchObject({ connected: false });
    const bob = await g.device(room, { key: (body as { key: string }).key, moves: true });
    await ann.all();
    expect(waiting(ann)).toEqual({ name: "Bob's board", connected: true });
    bob.leave();
    await expect.poll(() => waiting(ann)).toEqual({ name: "Bob's board", connected: false });

    // Nobody in the room of the match hears what goes on in that one.
    expect(JSON.stringify([bob.inbox, letIn.inbox])).not.toContain("waiting");
    await g.ask("/stop", { room, key });
    await ann.all();
    expect(waiting(ann)).toBeUndefined();
  });

  it("only says on a server that has it that there are such matches", async () => {
    expect((await (await setup()).device("HOME")).inbox[0]).toMatchObject({ twoHomes: {} });
    expect((await (await setup({ twoHomes: false })).device("HOME")).inbox[0]).not.toHaveProperty("twoHomes");
  });

  it("on the page in the own room: which match it has, and a new link without going there", async () => {
    const g = await setup();
    const own = async () => (await g.ask("/own", { home: "HOME" })).body;
    expect(await own()).toEqual({});
    const { room, key, link } = await g.make("HOME");
    await g.ask("/home", { room, key });
    expect(await own()).toEqual({ room, names: ["Ann's board", null] });
    // Nobody in the room of a match can ask about another one with its code.
    expect((await g.ask("/own", { home: room })).body).toEqual({});

    const ann = await g.device("HOME");
    const { body } = await g.ask("", { home: "HOME", name: "Ann's board", stays: true });
    const made = body as { room: string; key: string; link: string };
    expect(made.room).toBe(room);
    // Nor does one that comes in later.
    for (const device of [ann, await g.device("HOME")]) expect(await device.sentTo()).toEqual([]);
    const join = (l: string) => g.ask("/join", { room, link: l, name: "Bob's board" });
    expect((await join(link)).status).toBe(404);
    expect((await join(made.link)).status).toBe(200);
    expect(await own()).toEqual({ room, names: ["Ann's board", "Bob's board"] });
    await g.ask("/stop", { room, key });
    expect(await own()).toEqual({});
  });
});

describe("taking out the device that the first home let in", () => {
  it("works on the page of either home, and says at once to everybody that it is out", async () => {
    const g = await setup();
    const { room, key, bobsKey } = await g.both();
    const at = async (k: string) => (await g.ask("/at", { room, key: k })).body;
    for (const [by, other] of [
      [key, bobsKey],
      [bobsKey, key],
    ] as const) {
      const guest = g.store.matches.letIn(room, "remote")!;
      const letIn = { id: guest.id, role: "remote" };
      expect([await at(key), await at(bobsKey)]).toMatchObject([{ letIn }, { letIn }]);
      // It doesn't hear its own id, and it can't take itself out.
      expect(await at(guest.key)).not.toHaveProperty("letIn");
      expect((await g.ask("/out", { room, key: guest.key, guest: guest.id })).status).toBe(403);
      const phone = await g.device(room, { key: guest.key, moves: true });
      const there = await g.device(room, { key: other, moves: true });
      expect((await g.ask("/out", { room, key: by })).status).toBe(400);
      const out = (id: string) => g.ask("/out", { room, key: by, guest: id });
      expect(await out("another")).toEqual({ status: 200, body: { is: "answered" } });
      expect(g.store.matches.boardOf(room, guest.key)).toBe(2);
      expect(await out(guest.id)).toEqual({ status: 200, body: { is: "out" } });
      const told = { type: "board.out", role: "remote", by: by === key ? 1 : 2 };
      expect((await there.all()).filter((m) => m.type === "board.out")).toEqual([told]);
      await phone.all();
      expect([phone.closed(), await at(key)]).toEqual([CLOSE.later, expect.not.objectContaining({ letIn })]);
      there.leave();
    }
  });

  it("also when nobody is in the room", async () => {
    const g = await setup();
    const { room, key } = await g.both();
    const guest = g.store.matches.letIn(room, "camera")!;
    const out = () => g.ask("/out", { room, key, guest: guest.id });
    expect((await out()).body).toEqual({ is: "out" });
    expect(g.store.matches.guest(room)).toBeUndefined();
    expect((await out()).body).toEqual({ is: "answered" });
  });

  it("says that the other home has kept it, when that one was just first", async () => {
    const g = await setup();
    const { room, key, bobsKey } = await g.both();
    const guest = g.store.matches.letIn(room, "remote")!;
    const bob = await g.device(room, { key: bobsKey, moves: true });
    bob.send({ type: "board.guest", guest: guest.id, ours: true });
    await bob.all();
    expect((await g.ask("/out", { room, key, guest: guest.id })).body).toEqual({ is: "theirs" });
    expect(g.store.matches.boardOf(room, guest.key)).toBe(2);
  });
});

describe("stopping", () => {
  it("not by a device that the first home let in at the other board", async () => {
    const g = await setup();
    const { room, key, bobsKey } = await g.both();
    const guest = g.store.matches.letIn(room, "remote")!;
    for (const path of ["/stop", "/home"]) expect((await g.ask(path, { room, key: guest.key })).status).toBe(403);
    expect(g.store.matches.isClosed(room)).toBe(false);
    // As soon as they say that it is theirs it can.
    g.store.matches.accept(room, guest.id);
    expect((await g.ask("/stop", { room, key: guest.key })).status).toBe(204);
    expect([key, bobsKey].map((k) => g.store.matches.boardOf(room, k))).toEqual([undefined, undefined]);
  });

  it.each(["ann", "bob"])("closes the room for both homes, whoever does it: %s", async (who) => {
    const g = await setup();
    const { room, key, bobsKey } = await g.both();
    const devices = [
      await g.device(room, { key, moves: true }),
      await g.device(room, { key: bobsKey, moves: true }),
      await g.device(room, {}),
    ];
    expect((await g.ask("/stop", { room, key: who === "ann" ? key : bobsKey })).status).toBe(204);
    for (const d of devices) {
      // What was still on its way counts for nothing.
      d.send({ type: "game.start", config: { ...x01, boards: [1, 2] }, follows: null });
      await d.all();
      expect(d.closed()).toBe(CLOSE.matchOver);
    }
    expect(g.store.currentGame(room)).toBeUndefined();
    const late = await g.device(room, { key, moves: true });
    expect([late.inbox, late.closed()]).toEqual([[], CLOSE.matchOver]);
    // The first home plays in its own room again, and can make another match.
    const home = await g.device("HOME");
    home.send({ type: "game.start", config: x01 });
    expect([await home.sentTo(), await home.errors()]).toEqual([[], []]);
    home.send({ type: "game.abandon" });
    await home.all();
    expect((await g.make("HOME")).room).not.toBe(room);
  });
});

describe("past games", () => {
  /** One game at home, and one with Bob. */
  const played = async () => {
    const g = await setup();
    const log = (players: string[]) => throwDart(newGame({ ...x01, players } as never), { segment: "T20" });
    g.store.startGame("HOME", "own", log(["Ann", "Cas"]), null);
    g.store.dismissGame("HOME", "own", true);
    g.clock.now += 1000;
    const match = await g.both();
    g.store.startGame(match.room, "two", log(["Ann", "Bob"]), null);
    g.store.dismissGame(match.room, "two", true);
    const get = async (url: string) => {
      const res = await g.app.inject({ url: `/api/rooms/${url}` });
      return { status: res.statusCode, body: res.json<Record<string, unknown>>() };
    };
    const list = async (room: string) => (await get(`${room}/games`)).body["games"] as { id: string }[];
    return { ...g, ...match, get, list };
  };

  it("of the match show in the first home's own room too, also when it is over", async () => {
    const g = await played();
    const now = async () => [await g.list("HOME"), await g.list(g.room)];
    const both = [[{ id: "two", twoHomes: true }, { id: "own" }], [{ id: "two" }]];
    expect(await now()).toMatchObject(both);
    for (const list of await now()) expect(list.at(-1)).not.toHaveProperty("twoHomes");
    await g.ask("/stop", { room: g.room, key: g.key });
    expect(await now()).toMatchObject(both);
    expect(await g.get("HOME/games/two")).toMatchObject({ status: 200, body: { id: "two", twoHomes: true } });
  });

  it("count in the statistics there", async () => {
    const g = await played();
    const darts = async (room: string) => (await g.get(`${room}/players/ann/stats`)).body["x01"];
    expect(await darts("HOME")).toMatchObject({ games: 2, darts: 2 });
    expect(await darts(g.room)).toMatchObject({ games: 1, darts: 1 });
  });

  it("and nothing of that own room shows in the match, or in another room", async () => {
    const g = await played();
    expect((await g.get(`${g.room}/games/own`)).status).toBe(404);
    expect((await g.get(`${g.room}/players/cas/stats`)).body["x01"]).toMatchObject({ games: 0 });
    g.store.createRoom("OTHER");
    expect(await g.list("OTHER")).toEqual([]);
    for (const id of ["own", "two"]) expect((await g.get(`OTHER/games/${id}`)).status).toBe(404);
    // Nor does the first match see the games of the next one.
    await g.ask("/stop", { room: g.room, key: g.key });
    const next = await g.make("HOME");
    expect(await g.list(next.room)).toEqual([]);
    expect((await g.get(`${next.room}/games/two`)).status).toBe(404);
  });
});

describe("what nobody hears", () => {
  it("the first home's own room is in nothing that the match room or an answer says", async () => {
    const g = await setup();
    const { room, key, bobsKey, link } = await g.both();
    const devices = [
      await g.device(room, { key, moves: true }),
      await g.device(room, { key: bobsKey, moves: true }),
      await g.device(room, { moves: true }),
    ];
    const answers = [
      await g.ask("/look", { room, link }),
      await g.ask("/join", { room, link, name: "Cas" }),
      await g.ask("/home", { room, key: bobsKey }),
      await g.ask("/home", { room, key }),
      await g.ask("/stop", { room, key: bobsKey }),
    ];
    const rest = ["", "/games", "/stats/QW5u"].map((p) => g.app.inject({ url: `/api/rooms/${room}${p}` }));
    const said = JSON.stringify([
      ...(await Promise.all(devices.map((d) => d.all()))),
      ...answers,
      ...(await Promise.all(rest)).map((r) => r.body),
    ]);
    expect(said).toContain("Bob's board");
    expect(said).not.toContain("HOME");
  });

  it("no key, link or code is in the log of the server", async () => {
    const lines: string[] = [];
    const g = await setup({ logger: { level: "info", stream: { write: (line: string) => void lines.push(line) } } });
    const { room, key, bobsKey, link } = await g.both();
    await g.ask("/look", { room, link });
    await g.ask("/look", { room, link: "wrong-link-wrong-link" });
    await g.ask(`/look?link=${link}`, { room, link });
    await g.ask("/home", { room, key });
    await g.ask("/stop", { room, key: bobsKey });
    const log = lines.join("");
    expect(log).toContain("/api/matches/look");
    for (const secret of [room, key, bobsKey, link, "HOME", "wrong-link"]) expect(log).not.toContain(secret);
  });
});

describe("limits", () => {
  it("after 20 wrong links or keys an address gets no answer about another wrong one, and always about a right one", async () => {
    const g = await setup();
    const { room, key, link } = await g.make("HOME");
    for (let i = 0; i < 20; i++) {
      const wrong = { room, link: `wrong-wrong-wrong-${i}`, key: `wrong-wrong-wrong-${i}`, name: "Bob" };
      expect((await g.ask(["/look", "/join", "/home", "/stop"][i % 4]!, wrong)).status).toBe(404);
    }
    const paths = ["/look", "/join", "/home", "/stop"];
    const wrong = { room, link: "wrong-wrong-wrong-20", key: "wrong-wrong-wrong-20", name: "Bob" };
    for (const path of paths) expect((await g.ask(path, wrong)).status).toBe(429);
    const right = { room, link, key, name: "Bob's board" };
    const answers = [];
    for (const path of paths) answers.push((await g.ask(path, right)).status);
    expect(answers).toEqual([200, 200, 204, 204]);
  });

  it("counts what an address tries here and with a socket together", async () => {
    const g = await setup();
    const { room, key } = await g.make("HOME");
    // A socket that is made up for a test has no address.
    await g.app.listen({ port: 0, host: "127.0.0.1" });
    const { port } = g.app.server.address() as AddressInfo;
    const comesIn = (withKey: string) =>
      new Promise<string | number>((done) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
        ws.on("open", () =>
          ws.send(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "remote", key: withKey })),
        );
        ws.on("message", (data: Buffer) => {
          const m = JSON.parse(data.toString()) as ServerMessage;
          if (m.type === "welcome") done(m.board === 1 ? "at board 1" : "only watches");
          ws.close();
        });
        ws.on("close", done);
      });
    const asks = async () => {
      const init = { method: "POST", headers: { "content-type": "application/json" }, body: "" };
      init.body = JSON.stringify({ room, key: "wrong-wrong-wrong-wrong" });
      return (await fetch(`http://127.0.0.1:${port}/api/matches/stop`, init)).status;
    };
    expect(await comesIn(key)).toBe("at board 1");
    for (let i = 0; i < 10; i++) {
      expect(await comesIn(`wrong-wrong-wrong-${i}`)).toBe("only watches");
      expect(await asks()).toBe(404);
    }
    expect([await comesIn("wrong-wrong-wrong-10"), await asks()]).toEqual([CLOSE.later, 429]);
    expect(await comesIn(key)).toBe("at board 1");
  });

  it("makes as many as rooms in a minute, and answers as much as about rooms", async () => {
    const g = await setup({ roomsPerMinute: 2, readsPerMinute: 3 });
    const { room, link } = await g.make("HOME");
    await g.make("HOME");
    expect((await g.ask("", { home: "HOME", name: "Ann" })).status).toBe(429);
    for (let i = 0; i < 3; i++) await g.ask("/look", { room, link });
    for (const path of ["/look", "/join", "/home", "/back", "/stop"])
      expect((await g.ask(path, { room, link, home: "HOME", key: link, name: "Bob" })).status).toBe(429);
  });
});
