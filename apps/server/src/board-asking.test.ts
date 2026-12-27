/** A device in the room of a match without a key: it asks to be at a board, and somebody there has to say yes. */
import { PROTOCOL_VERSION, type ServerMessage } from "@knurl/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REST_MS } from "./ask-limit";
import { Hub, NOBODY_THERE_MS, OTHER_HOME_SAYS_MS } from "./hub";
import { keyId } from "./matches";
import { Store } from "./store";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

type Role = "remote" | "camera" | "scoreboard";

function setup() {
  const store = new Store(":memory:");
  store.createRoom("HOME");
  const { matches } = store;
  const made = matches.create("HOME", "MATCH", "Ann's board") as { key: string; link: string };
  const bob = matches.join("MATCH", made.link, "Bob's board") as { key: string };
  const hub = new Hub(store, { matches });
  const keys = [undefined, made.key, bob.key];
  let homes = 0;
  /** `address`: everybody has one of his own, unless a test says otherwise. */
  const enter = (board?: 1 | 2, role: Role = "remote", key = board && keys[board], address = `home ${homes++}`) => {
    const inbox: ServerMessage[] = [];
    const closed: number[] = [];
    const conn = { send: (m: object) => inbox.push(m as ServerMessage), close: (code: number) => closed.push(code) };
    const s = hub.open(conn, undefined, undefined, address);
    const send = (m: object) => s.message(JSON.stringify(m));
    send({ type: "hello", protocol: PROTOCOL_VERSION, room: "MATCH", role, ...(key && { key }) });
    const id = (inbox[0] as Extract<ServerMessage, { type: "welcome" }>).clientId;
    const members = () => inbox.filter((m) => m.type === "members").at(-1)!.members;
    return {
      ...{ id, inbox, send, closed, address },
      me: () => members().find((m) => m.clientId === id)!,
      /** Whose device it is that the first home let in. */
      guests: () => inbox.flatMap((m) => (m.type === "members" ? [m] : [])).at(-1)!.guests ?? [],
      owns: (guest: string, ours: boolean) => send({ type: "board.guest", guest, ours }),
      leave: () => s.close(),
      asks: (at: number | null) => send({ type: "board.ask", board: at }),
      says: (to: string, at: number, yes: boolean) => send({ type: "board.answer", to, board: at, yes }),
      /** The questions on its screen. */
      sees: () => members().flatMap((m) => (m.asks ? [{ who: m.clientId, ...m.asks }] : [])),
      board: () => members().find((m) => m.clientId === id)!.board,
      keys: () => inbox.flatMap((m) => (m.type === "match" ? [m] : [])),
      errors: () => inbox.flatMap((m) => (m.type === "error" ? [m.message] : [])),
    };
  };
  // The first 5 seconds of a room say nothing: everybody can still be on the way.
  const wait = (ms = NOBODY_THERE_MS) => vi.advanceTimersByTime(ms);
  return { hub, matches, enter, wait };
}

const NOT_YOU = "Somebody at that board has to say it";

describe("asking to be at a board", () => {
  it("shows at that board only, and a yes gives a key for it", () => {
    const g = setup();
    const [ann, bob, tv, camera] = [g.enter(1), g.enter(2), g.enter(2, "scoreboard"), g.enter(2, "camera")];
    const [phone, stranger] = [g.enter(), g.enter()];
    phone.asks(2);
    const question = [{ who: phone.id, board: 2, from: 2 }];
    for (const d of [bob, tv, phone]) expect(d.sees()).toEqual(question);
    for (const d of [ann, camera, stranger]) expect(d.sees()).toEqual([]);
    bob.says(phone.id, 2, true);
    expect(phone.keys()).toMatchObject([{ room: "MATCH" }]);
    for (const d of [bob, tv, phone]) expect(d.sees()).toEqual([]);
    // Until it comes in again with that key it is still at no board.
    expect(phone.board()).toBeUndefined();
    const again = g.enter(undefined, "remote", phone.keys()[0]!.key);
    expect(again.board()).toBe(2);
    for (const d of [ann, bob, tv, camera, stranger]) expect(d.keys()).toEqual([]);
    // Somebody of that board said it, so nobody has to answer for it.
    expect([again.guests(), bob.guests()]).toEqual([[], []]);
  });

  it("a no takes the question away and gives nothing, and it can choose again", () => {
    const g = setup();
    const [ann, bob, phone] = [g.enter(1), g.enter(2), g.enter()];
    phone.asks(2);
    // It has been here for longer than the no.
    g.wait(1000);
    bob.says(phone.id, 2, false);
    expect([bob.sees(), phone.sees(), phone.keys()]).toEqual([[], [], []]);
    expect(phone.me().denied).toEqual({ by: 2, times: 1, wait: REST_MS });
    expect(bob.inbox.at(-1)).not.toHaveProperty("members.0.denied");
    phone.asks(1);
    expect([ann.sees(), phone.errors()]).toEqual([[], ["Wait a moment before you ask again"]]);
    g.wait(REST_MS);
    phone.asks(1);
    expect(phone.me()).not.toHaveProperty("denied");
    expect([ann.sees(), bob.sees()]).toEqual([[{ who: phone.id, board: 1, from: 1 }], []]);
    phone.asks(null);
    expect([ann.sees(), phone.sees()]).toEqual([[], []]);
  });

  it("only somebody at that board can say it, on a remote or a screen", () => {
    const g = setup();
    const [ann, bob, camera] = [g.enter(1), g.enter(2), g.enter(2, "camera")];
    const [phone, stranger] = [g.enter(), g.enter()];
    phone.asks(2);
    for (const d of [ann, camera, stranger, phone]) {
      d.says(phone.id, 2, true);
      expect(d.errors()).toEqual([NOT_YOU]);
    }
    expect(phone.keys()).toEqual([]);
    // Nor is a yes for another board than the one that it asks for.
    phone.asks(1);
    bob.says(phone.id, 2, true);
    expect(phone.keys()).toEqual([]);
    // And nobody gets a key without asking.
    ann.says(stranger.id, 1, true);
    ann.says("nobody", 1, true);
    expect(stranger.keys()).toEqual([]);
  });

  it("only a device without a board can ask, in the room of a match, and not all the time", () => {
    const g = setup();
    const [bob, phone] = [g.enter(2), g.enter()];
    bob.asks(1);
    expect(bob.errors()).toEqual(["Only a device without a board can ask for one"]);
    for (let i = 0; i < 11; i++) phone.asks(1 + (i % 2));
    expect(phone.errors()).toEqual(["Wait a moment before you ask again"]);
    // It can always stop.
    phone.asks(null);
    expect(phone.errors()).toHaveLength(1);
    const store = new Store(":memory:");
    store.createRoom("OTHER");
    const inbox: ServerMessage[] = [];
    const s = new Hub(store).open({ send: (m) => inbox.push(m as ServerMessage), close: () => undefined });
    s.message(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room: "OTHER", role: "remote" }));
    s.message(JSON.stringify({ type: "board.ask", board: 1 }));
    expect(inbox.at(-1)).toMatchObject({ type: "error", code: "forbidden" });
  });
});

describe("when nobody is at the board of the other home", () => {
  it("the first home can say it after 2 minutes, and not before", () => {
    const g = setup();
    const [ann, bob, phone] = [g.enter(1), g.enter(2), g.enter()];
    phone.asks(2);
    g.wait(60 * 60_000);
    expect([ann.sees(), bob.sees()]).toMatchObject([[], [{ from: 2 }]]);
    bob.leave();
    // For a moment he can be right back. After that nobody can say it, and the phone knows that.
    g.wait(NOBODY_THERE_MS - 1);
    expect(phone.sees()).toMatchObject([{ from: 2 }]);
    g.wait(1);
    expect([ann.sees(), phone.sees()]).toEqual([[], [{ who: phone.id, board: 2 }]]);
    g.wait(OTHER_HOME_SAYS_MS - NOBODY_THERE_MS - 1);
    ann.says(phone.id, 2, true);
    expect([ann.sees(), ann.errors(), phone.keys()]).toEqual([[], [NOT_YOU], []]);
    // It moves by itself.
    g.wait(1);
    expect([ann.sees(), phone.sees()]).toMatchObject([[{ board: 2, from: 1 }], [{ board: 2, from: 1 }]]);
    ann.says(phone.id, 2, true);
    expect(g.matches.boardOf("MATCH", phone.keys()[0]!.key!)).toBe(2);
  });

  it("the question goes back when somebody comes to that board, also when the first home answers just then", () => {
    const g = setup();
    const [ann, phone] = [g.enter(1), g.enter()];
    g.wait(OTHER_HOME_SAYS_MS);
    phone.asks(2);
    expect(ann.sees()).toMatchObject([{ from: 1 }]);
    const bob = g.enter(2);
    expect([ann.sees(), bob.sees()]).toMatchObject([[], [{ from: 2 }]]);
    ann.says(phone.id, 2, true);
    expect([ann.errors(), phone.keys()]).toEqual([[NOT_YOU], []]);
  });

  it("a camera phone there can't answer, so it doesn't count", () => {
    const g = setup();
    const [ann, , phone] = [g.enter(1), g.enter(2, "camera"), g.enter()];
    g.wait(OTHER_HOME_SAYS_MS);
    phone.asks(2);
    expect(ann.sees()).toMatchObject([{ board: 2, from: 1 }]);
  });

  it("nor at the first one: then nobody can say it until somebody comes in", () => {
    const g = setup();
    const phone = g.enter();
    phone.asks(2);
    // Just after a restart they can all be on their way.
    expect(phone.sees()).toEqual([{ who: phone.id, board: 2, from: 2 }]);
    g.wait(OTHER_HOME_SAYS_MS);
    expect(phone.sees()).toEqual([{ who: phone.id, board: 2 }]);
    phone.says(phone.id, 2, true);
    expect([phone.errors(), phone.keys()]).toEqual([[NOT_YOU], []]);
    expect(g.enter(1).sees()).toEqual([{ who: phone.id, board: 2, from: 1 }]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("when nobody is at the board of the first home", () => {
  it("the other home never hears of it, however long it takes", () => {
    const g = setup();
    const [ann, bob, phone] = [g.enter(1), g.enter(2), g.enter()];
    ann.leave();
    phone.asks(1);
    g.wait(NOBODY_THERE_MS);
    expect(phone.sees()).toEqual([{ who: phone.id, board: 1 }]);
    g.wait(24 * 60 * 60_000);
    bob.says(phone.id, 1, true);
    expect([bob.sees(), bob.errors(), phone.keys()]).toEqual([[], [NOT_YOU], []]);
    // One of her own can.
    const back = g.enter(1);
    expect(back.sees()).toEqual([{ who: phone.id, board: 1, from: 1 }]);
    back.says(phone.id, 1, true);
    expect(g.matches.boardOf("MATCH", phone.keys()[0]!.key!)).toBe(1);
  });
});

describe("the timer", () => {
  it("doesn't run when nobody asks anything, or when everybody is gone", () => {
    const g = setup();
    const [ann, bob] = [g.enter(1), g.enter(2)];
    bob.leave();
    expect(vi.getTimerCount()).toBe(0);
    ann.leave();
    const phone = g.enter();
    phone.asks(1);
    expect(vi.getTimerCount()).toBe(1);
    phone.leave();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("goes with the question of a device that left", () => {
    const g = setup();
    const [bob, phone] = [g.enter(2), g.enter()];
    phone.asks(2);
    phone.leave();
    expect(bob.sees()).toEqual([]);
    bob.says(phone.id, 2, true);
    expect(bob.errors()).toEqual([]);
    bob.leave();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("after a no", () => {
  const at = "one address";
  it("coming in again doesn't help, and after three times it is over for this match", () => {
    const g = setup();
    const bob = g.enter(2);
    for (const times of [1, 2, 3]) {
      const phone = g.enter(undefined, "remote", undefined, at);
      if (times > 1) expect(phone.me().denied).toMatchObject({ by: 2, times: times - 1, wait: 0 });
      phone.asks(2);
      bob.says(phone.id, 2, false);
      phone.leave();
      const again = g.enter(undefined, "remote", undefined, at);
      again.asks(2);
      expect([again.errors(), again.me().denied, bob.sees()]).toEqual([
        ["Wait a moment before you ask again"],
        { by: 2, times, wait: REST_MS },
        [],
      ]);
      again.leave();
      g.wait(REST_MS);
    }
    const last = g.enter(undefined, "remote", undefined, at);
    last.asks(2);
    expect([last.errors(), bob.sees()]).toEqual([["Wait a moment before you ask again"], []]);
    // With a key nobody has to ask, also at that address.
    expect(g.enter(2, "remote", undefined, at).board()).toBe(2);
  });

  it("somebody else behind the same address can still ask, before it and after it", () => {
    const g = setup();
    const bob = g.enter(2);
    const [first, second] = [1, 2].map(() => g.enter(undefined, "remote", undefined, at)) as [
      ReturnType<typeof g.enter>,
      ReturnType<typeof g.enter>,
    ];
    first.asks(2);
    second.asks(2);
    bob.says(first.id, 2, false);
    expect(bob.sees()).toMatchObject([{ who: second.id }]);
    g.wait(1000);
    const third = g.enter(undefined, "remote", undefined, at);
    third.asks(2);
    expect(bob.sees()).toMatchObject([{ who: second.id }, { who: third.id }]);
    // But not one that got a no itself, and one of another address is no help.
    first.asks(2);
    expect(first.errors()).toEqual(["Wait a moment before you ask again"]);
    const [other, away] = [g.enter(), g.enter(undefined, "remote", undefined, "elsewhere")];
    for (const d of [other, away]) {
      d.asks(2);
      bob.says(d.id, 2, false);
    }
    away.leave();
    const back = g.enter(undefined, "remote", undefined, "elsewhere");
    back.asks(2);
    expect(back.errors()).toEqual(["Wait a moment before you ask again"]);
    bob.says(second.id, 2, false);
    first.asks(2);
    expect(first.errors()).toHaveLength(2);
    bob.says(third.id, 2, true);
    expect(third.keys()).toHaveLength(1);
  });
});

describe("a device that the first home let in while nobody was there", () => {
  /** Ann let a phone in at Bob's board, and it came in with its key. */
  const letIn = (role: Role = "remote") => {
    const g = setup();
    const ann = g.enter(1);
    const phone = g.enter(undefined, role);
    g.wait(OTHER_HOME_SAYS_MS);
    phone.asks(2);
    ann.says(phone.id, 2, true);
    phone.leave();
    const { key } = phone.keys()[0]!;
    const guest = g.enter(undefined, role, key, phone.address);
    expect(guest.board()).toBe(2);
    return { ...g, ann, guest, key: key!, id: g.matches.guests("MATCH")[0]!.id };
  };

  it("is asked about at that board once somebody is back, and not to itself or anybody else", () => {
    const g = letIn("camera");
    const byGuest = g.enter(undefined, "remote", g.matches.addKey("MATCH", 2, g.matches.guestOf(keyId(g.key)))!);
    expect([g.guest.guests(), byGuest.guests(), g.ann.guests(), g.enter().guests()]).toEqual([[], [], [], []]);
    const [bob, camera] = [g.enter(2), g.enter(2, "camera")];
    expect([bob.guests(), camera.guests()]).toEqual([[{ id: g.id, role: "camera" }], []]);
    for (const d of [g.ann, byGuest, camera, g.enter()]) {
      d.owns(g.id, true);
      expect(d.errors()).toEqual([NOT_YOU]);
    }
    expect(g.matches.guests("MATCH")).toHaveLength(1);
  });

  it("is one like the others after a yes, for everybody at that board", () => {
    const g = letIn();
    const [bob, tv] = [g.enter(2), g.enter(2, "scoreboard")];
    bob.owns(g.id, true);
    expect([bob.guests(), tv.guests(), g.guest.closed]).toEqual([[], [], []]);
    expect([g.guest.board(), g.matches.guestOf(keyId(g.key))]).toEqual([2, undefined]);
    // Somebody else pressed at the same moment.
    tv.owns(g.id, false);
    expect([g.guest.board(), g.guest.closed, tv.errors()]).toEqual([2, [], []]);
  });

  it("goes when somebody takes it out, with the ones that it let in and nothing else", () => {
    const g = letIn();
    const friend = g.enter();
    friend.asks(2);
    g.guest.says(friend.id, 2, true);
    const theirs = g.enter(undefined, "scoreboard", friend.keys()[0]!.key);
    const [bob, remote] = [g.enter(2), g.enter(1, "camera")];
    bob.owns(g.id, false);
    for (const d of [g.guest, theirs]) expect(d.closed).toEqual([1013]);
    expect(g.ann.inbox.filter((m) => m.type === "members").at(-1)!.members).toHaveLength(4);
    for (const key of [g.key, friend.keys()[0]!.key!]) expect(g.matches.boardOf("MATCH", key)).toBeUndefined();
    expect([bob.board(), g.ann.board(), bob.guests()]).toEqual([2, 1, []]);
    // What it still sends counts for nothing.
    g.guest.send({ type: "game.abandon", follows: null });
    expect(g.guest.errors()).toEqual(["Send hello first"]);
    // Only who can have let it in hears that.
    const heard = (d: typeof bob) => d.inbox.filter((m) => m.type === "board.out");
    expect([heard(g.ann), heard(bob), heard(remote)]).toEqual([[{ type: "board.out", role: "remote" }], [], []]);
    // That is a no as well: it can't ask at once.
    const back = g.enter(undefined, "remote", undefined, g.guest.address);
    back.asks(2);
    expect(back.me().denied).toEqual({ by: 2, times: 1, wait: REST_MS, out: true });
    expect(back.errors()).toEqual(["Wait a moment before you ask again"]);
  });

  it("also when it isn't there, and its darts that wait go too", () => {
    const g = letIn();
    const config = { kind: "x01", players: ["Ann", "Bob"], startScore: 501, boards: [1, 2] };
    g.ann.send({ type: "game.start", config, follows: null });
    const { game } = g.guest.inbox.filter((m) => m.type === "state").at(-1)!;
    const expect1 = { game: game!.id, turn: 1, darts: 0 };
    g.guest.send({ type: "throw", dart: { segment: "S1" }, id: "op-1", op: "op-1", expect: expect1 });
    const held = () => g.ann.inbox.filter((m) => m.type === "state").at(-1)!.held;
    expect(held()).toMatchObject({ turn: 1, darts: 1 });
    const bob = g.enter(2);
    bob.owns(g.id, false);
    expect(held()).toBeUndefined();

    const away = letIn();
    away.guest.leave();
    away.enter(2).owns(away.id, false);
    expect(away.matches.boardOf("MATCH", away.key)).toBeUndefined();
  });
});
