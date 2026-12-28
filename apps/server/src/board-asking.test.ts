/** A device in the room of a match without a key: it asks to be at a board, and somebody there has to say yes. */
import { PROTOCOL_VERSION, type ServerMessage } from "@knurl/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REST_MS } from "./ask-limit";
import { Hub, MAX_GUEST_CONNECTIONS, MAX_MEMBERS_PER_ROOM, NOBODY_THERE_MS, OTHER_HOME_SAYS_MS } from "./hub";
import { KEYS_PER_BOARD, keyId } from "./matches";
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
      /** The device that the first home let in, as far as this one hears of it. */
      guest: () => inbox.flatMap((m) => (m.type === "members" ? [m] : [])).at(-1)!.guest,
      state: () => inbox.flatMap((m) => (m.type === "state" ? [m] : [])).at(-1)!,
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
    expect([bob.guest(), again.me().guest, g.matches.guest("MATCH")]).toEqual([undefined, undefined, undefined]);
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
      // The minute is over, so there's nothing to say any more. The count stays.
      expect(phone.me().denied).toBeUndefined();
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
    last.leave();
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
    // It didn't ask anything yet, so it hears nothing of that no.
    expect([third.me().denied, first.me().denied?.times]).toEqual([undefined, 1]);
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
    // That was the third no from there: now it's about everybody at that address, except who has asked already.
    first.leave();
    second.leave();
    const thirdNo = g.enter(undefined, "remote", undefined, at);
    expect(thirdNo.me().denied?.times).toBe(2);
    thirdNo.leave();
    bob.says(third.id, 2, true);
    expect(third.keys()).toHaveLength(1);
  });
});

it("after the third no everybody at that address hears it, also beside the one that got it", () => {
  const g = setup();
  const bob = g.enter(2);
  const home = "one home";
  const phone = g.enter(undefined, "remote", undefined, home);
  for (const times of [1, 2, 3]) {
    phone.asks(2);
    bob.says(phone.id, 2, false);
    const beside = g.enter(undefined, "remote", undefined, home);
    expect(beside.me().denied?.times, `${times}`).toBe(times === 3 ? 3 : undefined);
    beside.leave();
    g.wait(REST_MS);
  }
});

it("hears how long it still has to wait, also when somebody comes in meanwhile", () => {
  const g = setup();
  const bob = g.enter(2);
  const phone = g.enter();
  phone.asks(2);
  bob.says(phone.id, 2, false);
  expect(phone.me().denied!.wait).toBe(REST_MS);
  g.wait(45_000);
  g.enter(1);
  expect(phone.me().denied!.wait).toBe(REST_MS - 45_000);
  g.wait(REST_MS);
  // That time went by is no news.
  const heard = phone.inbox.length;
  bob.asks(null);
  g.hub.boardsChanged("MATCH");
  expect(phone.inbox).toHaveLength(heard);
});

describe("a device that the first home let in while nobody was there", () => {
  const ONLY_THROWS = "This phone can only throw in this match.";
  type Entered = ReturnType<ReturnType<typeof setup>["enter"]>;
  /** Ann let a phone in at Bob's board, and it came in with its key. `asked`: as what it was then. */
  const letIn = (role: Role = "remote", asked = role) => {
    const g = setup();
    const ann = g.enter(1);
    const phone = g.enter(undefined, asked);
    g.wait(OTHER_HOME_SAYS_MS);
    phone.asks(2);
    ann.says(phone.id, 2, true);
    phone.leave();
    const key = phone.keys()[0]!.key!;
    const guest = g.enter(undefined, role, key, phone.address);
    expect(guest.board()).toBe(2);
    const works = () => g.matches.boardOf("MATCH", key) !== undefined;
    return { ...g, ann, guest, key, id: g.matches.guest("MATCH")!.id, works };
  };
  /** A game in which Bob begins. */
  const start = (ann: Entered, more: object = {}) =>
    ann.send({
      type: "game.start",
      config: { kind: "x01", players: ["Bob", "Ann"], startScore: 501, boards: [2, 1], ...more },
      follows: null,
    });

  it("shows at both boards until somebody answers, and only the board itself can say that it is theirs", () => {
    const g = letIn("camera");
    const [bob, tv, camera, stranger] = [g.enter(2), g.enter(2, "scoreboard"), g.enter(2, "camera"), g.enter()];
    const about = { id: g.id, role: "camera", connected: true };
    expect([g.ann, bob, tv].map((d) => d.guest())).toEqual([about, about, about]);
    expect([g.guest, camera, stranger].map((d) => d.guest())).toEqual([undefined, undefined, undefined]);
    // It knows of itself what it is, and nobody else hears that.
    expect(
      g.guest.inbox
        .filter((m) => m.type === "members")
        .at(-1)!
        .members.filter((m) => m.guest),
    ).toHaveLength(1);
    expect(g.guest.me().guest).toBe(true);
    for (const d of [g.ann, bob, stranger]) expect(JSON.stringify(d.inbox)).not.toContain('"guest":true');
    for (const d of [g.guest, camera, stranger]) for (const ours of [true, false]) d.owns(g.id, ours);
    g.ann.owns(g.id, true);
    for (const d of [g.guest, camera, stranger]) expect(d.errors()).toEqual([NOT_YOU, NOT_YOU]);
    expect(g.ann.errors()).toEqual([NOT_YOU]);
    expect(g.matches.guest("MATCH")).toEqual({ id: g.id, role: "camera" });
    g.guest.leave();
    expect([g.ann, bob].map((d) => d.guest()!.connected)).toEqual([false, false]);
  });

  it("throws, takes back, corrects and starts the next leg, but not a game, and it doesn't end one", () => {
    const g = letIn();
    g.guest.send({
      type: "game.start",
      config: { kind: "x01", players: ["Bob", "Ann"], startScore: 501, boards: [2, 1] },
      follows: null,
    });
    expect([g.guest.errors(), g.ann.state().game]).toEqual([[ONLY_THROWS], null]);
    start(g.ann, { startScore: 41, legs: 2 });
    const { id } = g.ann.state().game!;
    for (const m of [
      { type: "throw", dart: { segment: "S20" } },
      { type: "undo" },
      { type: "throw", dart: { segment: "S5" } },
      { type: "correct", turn: 0, index: 0, dart: { segment: "S1" } },
      { type: "throw", dart: { segment: "S5" } },
      { type: "remove", turn: 0, index: 1 },
      { type: "throw", dart: { segment: "D20" } },
      { type: "takeout", expect: { game: id, turn: 0, darts: 2 } },
    ])
      g.guest.send(m);
    expect(g.guest.errors()).toEqual([ONLY_THROWS]);
    expect(g.ann.state().game!.legs).toMatchObject([{ winner: 0 }]);
    g.guest.send({ type: "game.abandon", follows: id });
    expect(g.guest.errors()).toEqual([ONLY_THROWS, ONLY_THROWS]);
    expect(g.ann.state().game?.id).toBe(id);
  });

  it("answers no question, and doesn't count as somebody who is there: Bob's own phone gets in without it", () => {
    const g = letIn();
    const phone = g.enter();
    phone.asks(2);
    expect([g.guest.sees(), g.ann.sees()]).toEqual([[], [{ who: phone.id, board: 2, from: 1 }]]);
    for (const yes of [true, false]) g.guest.says(phone.id, 2, yes);
    expect([g.guest.errors(), phone.keys(), phone.me().denied]).toEqual([[NOT_YOU, NOT_YOU], [], undefined]);
    // Nor when it leaves: then the 2 minutes don't begin again.
    g.guest.leave();
    expect(g.ann.sees()).toHaveLength(1);
  });

  it("is the only one, also when it isn't connected: first it goes, then the next one can come in", () => {
    const g = letIn();
    g.guest.leave();
    const phone = g.enter();
    phone.asks(2);
    g.ann.says(phone.id, 2, true);
    expect([phone.keys(), g.ann.errors()]).toEqual([[], ["Take out the device that you let in first"]]);
    expect([g.ann.sees().length, g.ann.guest()]).toEqual([1, { id: g.id, role: "remote", connected: false }]);
    g.ann.owns(g.id, false);
    expect([g.ann.sees().length, g.ann.guest(), g.works()]).toEqual([1, undefined, false]);
    g.ann.says(phone.id, 2, true);
    expect(phone.keys()).toHaveLength(1);
    expect(g.enter(undefined, "remote", phone.keys()[0]!.key).me().guest).toBe(true);
    // An answer that was still on its way was about the first one.
    const bob = g.enter(2);
    for (const d of [bob, g.ann]) d.owns(g.id, false);
    bob.owns(g.id, true);
    expect([bob.guest()?.connected, bob.guest()?.id === g.id]).toEqual([true, false]);
  });

  it("never makes a key of the other home go, or takes one of its places", () => {
    const g = letIn();
    const keys = Array.from({ length: KEYS_PER_BOARD - 1 }, () => g.matches.addKey("MATCH", 2)!);
    for (let i = 0; i < 3; i++) {
      g.ann.owns(g.matches.guest("MATCH")!.id, false);
      const phone = g.enter();
      phone.asks(2);
      g.ann.says(phone.id, 2, true);
      expect(phone.keys()).toHaveLength(1);
    }
    for (const key of keys) expect(g.matches.boardOf("MATCH", key)).toBe(2);

    const other = letIn();
    const closed: number[] = [];
    const more = Array.from({ length: MAX_GUEST_CONNECTIONS }, () => {
      const s = other.hub.open({ send: () => undefined, close: (code) => closed.push(code) });
      s.message(
        JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room: "MATCH", role: "remote", key: other.key }),
      );
      return s;
    });
    expect([more.length, closed.splice(0)]).toEqual([MAX_GUEST_CONNECTIONS, [4429]]);
    for (let i = 0; i < MAX_MEMBERS_PER_ROOM; i++) expect(other.enter(2).board()).toBe(2);
  });

  it("is one like the others after a yes, for everybody at that board", () => {
    const g = letIn();
    const [bob, tv] = [g.enter(2), g.enter(2, "scoreboard")];
    bob.owns(g.id, true);
    expect([bob, tv, g.ann].map((d) => d.guest())).toEqual([undefined, undefined, undefined]);
    expect([g.guest.me().guest, g.guest.closed, g.matches.isWhose(keyId(g.key))]).toEqual([undefined, [], "theirs"]);
    expect(bob.inbox.filter((m) => m.type === "board.kept")).toEqual([]);
    // Somebody else pressed at the same moment, and now the first home has nothing to say about it any more.
    for (const d of [tv, g.ann]) {
      d.owns(g.id, false);
      expect(d.inbox.filter((m) => m.type === "board.kept")).toEqual([{ type: "board.kept", theirs: true }]);
    }
    expect([g.guest.board(), g.guest.closed, tv.errors(), g.ann.errors()]).toEqual([2, [], [], []]);
    const phone = g.enter();
    phone.asks(2);
    g.guest.says(phone.id, 2, true);
    expect(phone.keys()).toHaveLength(1);
    start(g.guest);
    expect([g.guest.errors(), g.ann.state().game?.config.players]).toEqual([[], ["Bob", "Ann"]]);
  });

  it.each([1, 2] as const)("goes when board %i takes it out, and nothing else does", (by) => {
    const g = letIn();
    const [bob, annsCamera] = [g.enter(2), g.enter(1, "camera")];
    const [taker, other] = by === 1 ? [g.ann, bob] : [bob, g.ann];
    taker.owns(g.id, false);
    expect([g.guest.closed, g.works()]).toEqual([[1013], false]);
    expect([bob.board(), g.ann.board(), bob.guest(), g.ann.guest()]).toEqual([2, 1, undefined, undefined]);
    // What it still sends counts for nothing.
    g.guest.send({ type: "undo" });
    expect(g.guest.errors()).toEqual(["Send hello first"]);
    // The other home hears it, and whoever pressed: once, and only because it is so.
    const heard = (d: Entered) => d.inbox.filter((m) => m.type === "board.out");
    const told = { type: "board.out", role: "remote", by };
    expect([heard(other), heard(taker), heard(annsCamera)]).toEqual([[told], [told], []]);
    taker.owns(g.id, false);
    expect(taker.inbox.at(-1)).toEqual({ type: "board.kept", theirs: false });
    // That is a no as well: it can't ask at once.
    const back = g.enter(undefined, "remote", undefined, g.guest.address);
    back.asks(2);
    expect(back.me().denied).toEqual({ by, times: 1, wait: REST_MS, out: true });
    expect(back.errors()).toEqual(["Wait a moment before you ask again"]);
  });

  it("also when it isn't there, and its darts that wait go too", () => {
    const g = letIn();
    start(g.ann, { players: ["Ann", "Bob"], boards: [1, 2] });
    const expect1 = { game: g.guest.state().game!.id, turn: 1, darts: 0 };
    g.guest.send({ type: "throw", dart: { segment: "S1" }, id: "op-1", op: "op-1", expect: expect1 });
    expect(g.ann.state().held).toMatchObject({ turn: 1, darts: 1 });
    g.enter(2).owns(g.id, false);
    expect(g.ann.state().held).toBeUndefined();

    const away = letIn();
    away.guest.leave();
    away.enter(2).owns(away.id, false);
    expect(away.works()).toBe(false);
  });

  it("goes on this server too when it was taken out on another one, before anything that it sends counts", () => {
    const g = letIn();
    start(g.ann);
    g.matches.takeOut("MATCH", g.id);
    // As long as it says nothing it is still here, but never as one of that board.
    const phone = g.enter();
    phone.asks(2);
    expect([g.guest.sees(), g.ann.sees().map((q) => q.from)]).toEqual([[], [1]]);
    g.guest.send({ type: "throw", dart: { segment: "T20" } });
    expect([g.guest.closed, g.ann.state().game!.turns.flat()]).toEqual([[1013], []]);
    expect(g.ann.inbox.filter((m) => m.type === "members").at(-1)!.members).toHaveLength(2);
  });

  it("hears that it is one of that board when somebody said so on another server", () => {
    const g = letIn();
    g.matches.accept("MATCH", g.id);
    expect(g.guest.me().guest).toBe(true);
    g.guest.send({ type: "ping" });
    expect([g.guest.me().guest, g.guest.closed]).toEqual([undefined, []]);
  });

  it("shows as what it came in, not as what it asked as", () => {
    const g = letIn("remote", "scoreboard");
    expect(g.ann.guest()).toEqual({ id: g.id, role: "remote", connected: true });
    expect(letIn("scoreboard").ann.guest()!.role).toBe("scoreboard");
  });
});
