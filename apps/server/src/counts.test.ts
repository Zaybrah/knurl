/** A computer that offers to look at the pictures of a camera phone: who it is, which phone said yes, and what goes on. */
import { COUNT_NUMBERS, PROTOCOL_VERSION, type Role, type ServerMessage } from "@knurl/protocol";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { buildApp } from "./app";
import { countName, CountNumbers, newCountKey } from "./count-numbers";
import { keyId } from "./matches";
import { COUNT_CHOICES_PER_DEVICE, Hub, VIDEO_SIGNALS_PER_DEVICE, type HubOptions } from "./hub";
import { Store } from "./store";

const sdp =
  "v=0\r\na=candidate:1 1 udp 2122 192.168.7.7 5000 typ host\r\na=candidate:2 1 udp 2122 84.22.1.9 5000 typ host\r\n";
const offer = { kind: "offer", call: "a1", sdp };
const answer = { kind: "answer", call: "a1", sdp };
type Of<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>;

function setup(options: HubOptions = {}) {
  const clock = { now: 1_000_000 };
  const hub = new Hub(new Store(":memory:"), {
    ...{ now: () => clock.now, burst: 1e9, roomBurst: 1e9, video: true },
    ...options,
  });
  const room = hub.createRoom();
  const enter = (role: Role, { key = "", into = room, waiting = 0 } = {}) => {
    const inbox: ServerMessage[] = [];
    /** What the server asked, for the test to answer. */
    const asked: ((yes: boolean) => void)[] = [];
    const s = hub.open({
      send: (m) => void inbox.push(JSON.parse(JSON.stringify(m)) as ServerMessage),
      close: () => {},
      isThere: (then) => void asked.push(then),
      waiting: () => waiting,
    });
    const send = (m: object) => s.message(JSON.stringify(m));
    send({ type: "hello", protocol: PROTOCOL_VERSION, room: into, role, ...(key && { key }) });
    const all = <T extends ServerMessage["type"]>(type: T) => inbox.filter((m) => m.type === type) as Of<T>[];
    const { clientId: id } = all("welcome")[0]!;
    return {
      ...{ id, inbox, asked, send, all },
      leave: () => s.close(),
      offers: (was?: string) => {
        send({ type: "count.offer", state: "offers", ...(was && { key: was }) });
        return all("count.offered").at(-1)!;
      },
      says: (name: string, yes = true) => send({ type: "count.answer", name, yes }),
      signal: (to: string, data: unknown) => send({ type: "count.signal", to, data }),
      /** A device as this one sees it. */
      sees: (of: string) =>
        all("members")
          .at(-1)!
          .members.find((m) => m.clientId === of),
    };
  };
  return { hub, clock, room, enter };
}
/** A phone that said yes to this computer. */
function pair(options?: HubOptions) {
  const s = setup(options);
  const [computer, phone] = [s.enter("scoreboard"), s.enter("camera")];
  const is = computer.offers();
  phone.says(is.name);
  return { ...s, computer, phone, is };
}

describe("the number of a computer", () => {
  it("comes from the server, and everybody in the room gets it with the name", () => {
    const { enter } = setup();
    const [computer, phone] = [enter("scoreboard"), enter("camera")];
    expect(computer.all("welcome")[0]!.counts).toBe(true);
    computer.send({ type: "count.offer", state: "can" });
    expect(phone.sees(computer.id)!.counts).toEqual({});
    const { number, name, key } = computer.offers();
    expect(number).toBeGreaterThanOrEqual(COUNT_NUMBERS.from);
    expect(number).toBeLessThanOrEqual(COUNT_NUMBERS.to);
    expect(name).toBe(countName(key));
    expect(phone.sees(computer.id)!.counts).toEqual({ number, name });
    // Only that computer has the key.
    expect(JSON.stringify(phone.inbox)).not.toContain(key);
    computer.send({ type: "count.offer", state: "off" });
    expect(phone.sees(computer.id)).not.toHaveProperty("counts");
  });

  it("is never the same for two in a room, also when all of them are taken but one", () => {
    const numbers = new CountNumbers();
    const taken = new Set<number>();
    for (let i = COUNT_NUMBERS.from; i <= COUNT_NUMBERS.to; i++) {
      const number = numbers.numberOf(countName(newCountKey()), taken)!;
      expect(taken.has(number)).toBe(false);
      taken.add(number);
    }
    expect(numbers.numberOf("x", taken)).toBeNull();
    const { enter } = setup();
    const all = Array.from({ length: 16 }, () => enter("scoreboard").offers());
    expect(new Set(all.map((c) => c.number)).size).toBe(16);
  });

  it("stays after a reload, also when nobody else was in the room, and a new tab is another computer", () => {
    const { enter } = setup();
    const before = enter("scoreboard");
    const is = before.offers();
    before.leave();
    const after = enter("scoreboard");
    expect(after.offers(is.key)).toEqual(is);
    expect(enter("scoreboard").offers().name).not.toBe(is.name);
  });

  it("stays when it is said again, also when the number that it would have had is free by then", () => {
    const { hub, enter } = setup();
    const { countNumbers } = hub as unknown as { countNumbers: CountNumbers };
    const first = (key: string) => countNumbers.numberOf(countName(key), new Set());
    const key = newCountKey();
    let same = newCountKey();
    while (first(same) !== first(key)) same = newCountKey();
    const [a, b] = [enter("scoreboard"), enter("scoreboard")];
    a.offers(key);
    const is = b.offers(same);
    expect(is.number).not.toBe(first(key));
    a.leave();
    expect(b.offers(same)).toEqual(is);
  });
});

describe("two tabs with the same key", () => {
  it("are two computers: the first one keeps its number and its yes", () => {
    const { enter, computer, phone, is } = pair();
    const second = enter("scoreboard");
    second.offers(is.key);
    // Nothing until the first one has answered.
    expect(second.all("count.offered")).toEqual([]);
    expect(computer.asked).toHaveLength(1);
    computer.asked[0]!(true);
    const other = second.all("count.offered")[0]!;
    expect(other.name).not.toBe(is.name);
    expect(other.number).not.toBe(is.number);
    expect(other.key).not.toBe(is.key);
    expect(phone.sees(computer.id)!.counts).toEqual({ number: is.number, name: is.name });
    expect(second.all("count.pair")).toEqual([]);
    phone.signal(second.id, offer);
    expect(second.all("count.signal")).toEqual([]);
    phone.signal(computer.id, offer);
    expect(computer.all("count.signal")).toHaveLength(1);
  });

  it("are one when the first gives no answer, as after sleep", () => {
    const { enter, computer, phone, is } = pair();
    const second = enter("scoreboard");
    second.offers(is.key);
    computer.asked[0]!(false);
    expect(second.all("count.offered")).toEqual([is]);
    expect(phone.sees(computer.id)).not.toHaveProperty("counts");
    expect(phone.all("count.pair").at(-1)).toMatchObject({ with: second.id, name: is.name });
    // The first one is there after all, and can't pass anything on any more.
    computer.signal(phone.id, answer);
    expect(phone.all("count.signal")).toEqual([]);
  });

  it("are never one, also with three at the same time, or when one leaves or stops before the answer", () => {
    const { enter, computer, is } = pair();
    const [a, b, left, stopped] = [1, 2, 3, 4].map(() => enter("scoreboard")) as [
      ...[typeof computer, typeof computer, typeof computer, typeof computer],
    ];
    for (const d of [a, b, left, stopped]) d.offers(is.key);
    left.leave();
    stopped.send({ type: "count.offer", state: "can" });
    for (const then of computer.asked) then(false);
    // The second one now asks the one that came in between.
    expect(a.all("count.offered")[0]).toMatchObject({ name: is.name });
    expect(b.all("count.offered")).toEqual([]);
    a.asked[0]!(true);
    expect(b.all("count.offered")[0]!.name).not.toBe(is.name);
    for (const d of [left, stopped]) expect(d.all("count.offered")).toEqual([]);
    const names = a
      .all("members")
      .at(-1)!
      .members.flatMap((m) => m.counts?.name ?? []);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("a tab that waits for the answer of another one", () => {
  it.each(["stops", "leaves"])("changes nothing any more when it %s", (what) => {
    const { enter, computer, phone, is } = pair();
    const second = enter("scoreboard");
    second.offers(is.key);
    if (what === "leaves") second.leave();
    else second.send({ type: "count.offer", state: "can" });
    computer.asked[0]!(false);
    expect(second.all("count.offered")).toEqual([]);
    expect(phone.sees(computer.id)!.counts).toEqual({ number: is.number, name: is.name });
  });
});

describe("the yes of a phone", () => {
  it("is for one computer, and gives those two a key that nobody else gets", () => {
    const { enter, computer, phone, is } = pair();
    const other = enter("camera");
    const [mine, theirs] = [phone.all("count.pair"), computer.all("count.pair")];
    expect(mine).toEqual([{ type: "count.pair", with: computer.id, name: is.name, key: expect.any(String) as string }]);
    expect(theirs).toEqual([{ ...mine[0], with: phone.id }]);
    expect(mine[0]!.key).not.toBe(is.key);
    expect(JSON.stringify(other.inbox)).not.toContain(mine[0]!.key);
    expect(computer.sees(phone.id)!.countedBy).toEqual({ name: is.name, yes: true });
  });

  it("isn't for another computer that gets the same number", () => {
    const { enter, computer, phone, is } = pair();
    computer.leave();
    // Whatever its number is: the phone said yes to a name.
    const next = enter("scoreboard");
    next.offers();
    phone.signal(next.id, offer);
    expect(next.all("count.signal")).toEqual([]);
    expect(next.all("count.pair")).toEqual([]);
    const back = enter("scoreboard");
    back.offers(is.key);
    phone.signal(back.id, offer);
    expect(back.all("count.signal")).toHaveLength(1);
    // A new key for the new connection.
    const keys = phone.all("count.pair").map((p) => p.key);
    expect(new Set(keys).size).toBe(2);
    expect(back.all("count.pair")[0]!.key).toBe(keys[1]);
  });

  it("can come before the computer is there, and ends with a no", () => {
    const { enter, clock } = setup();
    const phone = enter("camera");
    const key = newCountKey();
    phone.says(countName(key));
    const computer = enter("scoreboard");
    computer.offers(key);
    expect(phone.all("count.pair")).toHaveLength(1);
    phone.says(countName(key), false);
    expect(computer.sees(phone.id)!.countedBy).toMatchObject({ yes: false });
    phone.signal(computer.id, offer);
    computer.signal(phone.id, answer);
    expect([...phone.all("count.signal"), ...computer.all("count.signal")]).toEqual([]);
    clock.now += 60_000;
  });
});

describe("what the two tell each other", () => {
  it("goes only between them, with only addresses inside a home", () => {
    const { enter, computer, phone } = pair();
    const others = [enter("scoreboard"), enter("camera"), enter("remote")];
    others[0]!.offers();
    phone.signal(computer.id, offer);
    computer.signal(phone.id, answer);
    computer.signal(phone.id, { kind: "cant", call: "a1", reason: "busy" });
    expect(computer.all("count.signal")).toMatchObject([{ from: phone.id, data: { kind: "offer", call: "a1" } }]);
    expect(phone.all("count.signal").map((m) => m.data.kind)).toEqual(["answer", "cant"]);
    expect(JSON.stringify(computer.all("count.signal"))).toContain("192.168.7.7");
    expect(JSON.stringify([computer.inbox, phone.inbox])).not.toContain("84.22.1.9");
    for (const d of others) {
      d.signal(computer.id, offer);
      d.signal(phone.id, answer);
      phone.signal(d.id, offer);
      computer.signal(d.id, answer);
    }
    // Not in the wrong direction either.
    phone.signal(computer.id, answer);
    computer.signal(phone.id, offer);
    expect(computer.all("count.signal")).toHaveLength(1);
    expect(phone.all("count.signal")).toHaveLength(2);
    for (const d of others) expect(d.all("count.signal")).toEqual([]);
  });

  it("doesn't pile up for a device that doesn't read", () => {
    const { enter, phone } = pair();
    const stuck = enter("scoreboard", { waiting: 1e6 });
    phone.says(stuck.offers().name);
    phone.signal(stuck.id, offer);
    expect(stuck.all("count.pair")).toHaveLength(1);
    expect(stuck.all("count.signal")).toEqual([]);
  });

  it("has limits, and never gives an error that makes a camera page hold back its darts", () => {
    const { computer, phone, is } = pair();
    for (let i = 0; i < 2 * VIDEO_SIGNALS_PER_DEVICE; i++) phone.signal(computer.id, offer);
    expect(computer.all("count.signal")).toHaveLength(VIDEO_SIGNALS_PER_DEVICE);
    const told = computer.all("members").length;
    for (let i = 0; i < 2 * COUNT_CHOICES_PER_DEVICE; i++) phone.says(is.name, i % 2 > 0);
    // One of them was the yes at the start.
    expect(computer.all("members").length - told).toBe(COUNT_CHOICES_PER_DEVICE - 1);
    expect(phone.all("error")).toEqual([]);
  });
});

describe("who can't", () => {
  it("a device of another kind, or anybody on a server without the camera on the TV", () => {
    const { enter, is } = pair();
    const [remote, camera, screen] = [enter("remote"), enter("camera"), enter("scoreboard")];
    for (const d of [remote, camera]) d.send({ type: "count.offer", state: "offers" });
    for (const d of [remote, screen]) d.says(is.name);
    for (const d of [remote, camera, screen]) expect(d.all("error")[0]).toMatchObject({ code: "forbidden" });
    expect([remote, camera].flatMap((d) => d.all("count.offered"))).toEqual([]);
    const off = setup({ video: false });
    const computer = off.enter("scoreboard");
    computer.send({ type: "count.offer", state: "offers" });
    expect(computer.all("welcome")[0]).not.toHaveProperty("counts");
    expect(computer.all("count.offered")).toEqual([]);
  });

  it("anybody during a test evening, because no camera counts then", () => {
    let isOn = false;
    const tests = {
      ...{ state: () => (isOn ? ("on" as const) : null), turn: () => true },
      ...{ gameStarted: () => undefined, isTest: () => false },
    };
    const { computer, phone, is } = pair({ testEvenings: tests });
    isOn = true;
    phone.send({ type: "ping" });
    phone.send({ type: "camera.status", status: "watching", pictures: true });
    expect(phone.all("members").at(-1)!.testEvening).toBe(true);
    expect(phone.sees(computer.id)).not.toHaveProperty("counts");
    phone.signal(computer.id, offer);
    expect(computer.all("count.signal")).toEqual([]);
    expect(is.number).toBeGreaterThan(0);
  });

  it("but after the test evening the two get their key, also when they only said it during that", () => {
    let isOn = true;
    const tests = {
      ...{ state: () => (isOn ? ("on" as const) : null), turn: () => true },
      ...{ gameStarted: () => undefined, isTest: () => false },
    };
    const { enter, computer, phone, is } = pair({ testEvenings: tests });
    const no = enter("camera");
    no.says(is.name, false);
    expect([...phone.all("count.pair"), ...computer.all("count.pair")]).toEqual([]);
    isOn = false;
    // Any device that says something.
    no.send({ type: "ping" });
    expect(phone.sees(computer.id)!.counts).toEqual({ number: is.number, name: is.name });
    const { key } = phone.all("count.pair")[0]!;
    expect(phone.all("count.pair")).toEqual([{ type: "count.pair", with: computer.id, name: is.name, key }]);
    expect(computer.all("count.pair")).toEqual([{ type: "count.pair", with: phone.id, name: is.name, key }]);
    expect(no.all("count.pair")).toEqual([]);
    // Once, and not with every list of devices after it.
    enter("remote");
    expect(phone.all("count.pair")).toHaveLength(1);
    phone.signal(computer.id, offer);
    expect(computer.all("count.signal")).toHaveLength(1);
  });

  it("a device of the other home, a guest, or one without a board", () => {
    const KEYS = ["key-of-ann-0123456", "key-of-bob-0123456", "key-of-guest-01234"];
    const guests = [keyId(KEYS[2]!)];
    const boards = [
      { board: 1, name: "Ann's board" },
      { board: 2, name: "Bob's board" },
    ];
    const { enter } = setup({
      matches: {
        boards: () => boards,
        boardOf: (_room, key) => [undefined, 1, 2, 2][KEYS.indexOf(key) + 1],
        ...{ addKey: () => null, letIn: () => null, guest: () => undefined, guestIs: () => undefined },
        ...{ accept: () => false, takeOut: () => false, awayAt: () => null, isAtHome: () => false },
        ...{ waitingAt: () => null, homeOf: () => null, goesHome: () => false, seen: () => undefined },
        ...{
          isClosed: () => false,
          isWhose: (key: string) => (guests.includes(key) ? ("guest" as const) : ("theirs" as const)),
        },
      },
    });
    const ann = { computer: enter("scoreboard", { key: KEYS[0]! }), phone: enter("camera", { key: KEYS[0]! }) };
    const bob = { computer: enter("scoreboard", { key: KEYS[1]! }), phone: enter("camera", { key: KEYS[1]! }) };
    const watcher = enter("scoreboard");
    const is = ann.computer.offers();
    expect(ann.phone.sees(ann.computer.id)!.counts).toEqual({ number: is.number, name: is.name });
    for (const d of [bob.phone, bob.computer, watcher]) expect(JSON.stringify(d.inbox)).not.toContain(is.name);
    watcher.send({ type: "count.offer", state: "offers" });
    expect(watcher.all("error")[0]).toMatchObject({ code: "forbidden" });
    // Also when it knows the name.
    bob.phone.says(is.name);
    bob.phone.signal(ann.computer.id, offer);
    ann.computer.signal(bob.phone.id, answer);
    expect([...bob.phone.all("count.pair"), ...ann.computer.all("count.pair")]).toEqual([]);
    expect([...bob.phone.all("count.signal"), ...ann.computer.all("count.signal")]).toEqual([]);
    ann.phone.says(is.name);
    ann.phone.signal(ann.computer.id, offer);
    expect(ann.computer.all("count.signal")).toHaveLength(1);

    // At Bob's board, and nobody there has said that it is theirs.
    const guest = { computer: enter("scoreboard", { key: KEYS[2]! }), phone: enter("camera", { key: KEYS[2]! }) };
    guest.computer.send({ type: "count.offer", state: "offers" });
    guest.phone.says(bob.computer.offers().name);
    for (const d of [guest.computer, guest.phone]) expect(d.all("error")[0]).toMatchObject({ code: "forbidden" });
    expect(guest.phone.all("count.pair")).toEqual([]);

    // One that was theirs until now.
    guests.push(keyId(KEYS[0]!));
    for (const d of [ann.computer, ann.phone]) d.send({ type: "ping" });
    ann.phone.signal(ann.computer.id, offer);
    expect(ann.computer.all("count.signal")).toHaveLength(1);
  });
});

describe("over a real connection", () => {
  const cleanUp: (() => unknown)[] = [];
  afterEach(async () => {
    for (const work of cleanUp.splice(0).reverse()) await work();
  });
  it("the server asks the first tab itself, and waits 2 seconds at most", async () => {
    const store = new Store(":memory:");
    const app = await buildApp({ store, cameraOnTv: true });
    cleanUp.push(
      () => store.close(),
      () => app.close(),
    );
    await app.listen({ port: 0, host: "127.0.0.1" });
    const { port } = app.server.address() as AddressInfo;
    const room = (await app.inject({ method: "POST", url: "/api/rooms" })).json<{ code: string }>().code;
    const computer = async (autoPong: boolean, key?: string) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { autoPong });
      cleanUp.push(() => socket.terminate());
      const got: ServerMessage[] = [];
      socket.on("message", (data: Buffer) => got.push(JSON.parse(data.toString()) as ServerMessage));
      await new Promise((r) => socket.once("open", r));
      socket.send(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room, role: "scoreboard" }));
      socket.send(JSON.stringify({ type: "count.offer", state: "offers", ...(key && { key }) }));
      const offered = () => got.find((m) => m.type === "count.offered");
      await expect.poll(offered, { timeout: 5000 }).toBeTruthy();
      return { socket, is: offered()! };
    };
    const first = await computer(true);
    const second = await computer(true, first.is.key);
    expect(second.is.name).not.toBe(first.is.name);
    // One that sleeps: the connection is there, and nobody answers on it.
    const asleep = await computer(false);
    expect((await computer(true, asleep.is.key)).is).toEqual(asleep.is);
    // And one that is gone.
    second.socket.terminate();
    expect((await computer(true, second.is.key)).is).toEqual(second.is);
  });
});
