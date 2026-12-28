/** A device in the room of a match without a key: it asks to be at a board, and somebody there has to say yes. */
import { PROTOCOL_VERSION, type ServerMessage } from "@knurl/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hub, NOBODY_THERE_MS } from "./hub";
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
  const enter = (board?: 1 | 2, role: Role = "remote", key = board && keys[board]) => {
    const inbox: ServerMessage[] = [];
    const s = hub.open({ send: (m) => inbox.push(m as ServerMessage), close: () => undefined });
    const send = (m: object) => s.message(JSON.stringify(m));
    send({ type: "hello", protocol: PROTOCOL_VERSION, room: "MATCH", role, ...(key && { key }) });
    const id = (inbox[0] as Extract<ServerMessage, { type: "welcome" }>).clientId;
    const members = () => inbox.filter((m) => m.type === "members").at(-1)!.members;
    return {
      ...{ id, inbox, send },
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
  });

  it("a no takes the question away and gives nothing, and it can choose again", () => {
    const g = setup();
    const [ann, bob, phone] = [g.enter(1), g.enter(2), g.enter()];
    phone.asks(2);
    bob.says(phone.id, 2, false);
    expect([bob.sees(), phone.sees(), phone.keys()]).toEqual([[], [], []]);
    phone.asks(1);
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

describe("when nobody is at that board", () => {
  it("the other home can say it after 5 seconds, and not before", () => {
    const g = setup();
    const [ann, bob, phone] = [g.enter(1), g.enter(2), g.enter()];
    phone.asks(2);
    g.wait(60_000);
    expect([ann.sees(), bob.sees()]).toMatchObject([[], [{ from: 2 }]]);
    bob.leave();
    g.wait(NOBODY_THERE_MS - 1);
    expect([ann.sees(), phone.sees()]).toMatchObject([[], [{ from: 2 }]]);
    ann.says(phone.id, 2, true);
    expect([ann.errors(), phone.keys()]).toEqual([[NOT_YOU], []]);
    g.wait(1);
    // It moves by itself.
    expect([ann.sees(), phone.sees()]).toMatchObject([[{ board: 2, from: 1 }], [{ board: 2, from: 1 }]]);
    ann.says(phone.id, 2, true);
    expect(g.matches.boardOf("MATCH", phone.keys()[0]!.key!)).toBe(2);
  });

  it("the question goes back when somebody comes to that board, also when the other home answers just then", () => {
    const g = setup();
    const [ann, phone] = [g.enter(1), g.enter()];
    g.wait();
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
    g.wait();
    phone.asks(2);
    expect(ann.sees()).toMatchObject([{ board: 2, from: 1 }]);
  });

  it("nor at the other one: then it says so, until somebody comes in", () => {
    const g = setup();
    const phone = g.enter();
    phone.asks(1);
    // Just after a restart they can all be on their way.
    expect(phone.sees()).toEqual([{ who: phone.id, board: 1, from: 1 }]);
    g.wait();
    expect(phone.sees()).toEqual([{ who: phone.id, board: 1 }]);
    phone.says(phone.id, 1, true);
    expect([phone.errors(), phone.keys()]).toEqual([[NOT_YOU], []]);
    const bob = g.enter(2);
    expect(bob.sees()).toEqual([{ who: phone.id, board: 1, from: 2 }]);
  });

  it("the two boards are empty one after the other, and each time the question moves on time", () => {
    const g = setup();
    const [ann, bob, phone] = [g.enter(1), g.enter(2), g.enter()];
    g.wait(60_000);
    phone.asks(2);
    bob.leave();
    g.wait(3000);
    ann.leave();
    g.wait(1999);
    expect(phone.sees()).toMatchObject([{ from: 2 }]);
    g.wait(1);
    expect(phone.sees()).toMatchObject([{ from: 1 }]);
    g.wait(3000);
    expect(phone.sees()[0]).not.toHaveProperty("from");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("no timer runs when nobody asks anything, or when everybody is gone", () => {
    const g = setup();
    const [ann, bob] = [g.enter(1), g.enter(2)];
    bob.leave();
    expect(vi.getTimerCount()).toBe(0);
    ann.leave();
    // Alone in the room, in the 5 seconds in which the others can be on their way.
    const phone = g.enter();
    phone.asks(1);
    expect(vi.getTimerCount()).toBe(1);
    phone.leave();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a question of a device that left is gone, and an empty room keeps no timer", () => {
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
