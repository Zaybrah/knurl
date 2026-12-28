/** What a phone and a screen tell each other through the server to show the camera on the TV. */
import { PROTOCOL_VERSION, type Role, type ServerMessage } from "@knurl/protocol";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { buildApp, type AppOptions } from "./app";
import { loadConfig } from "./config";
import { Hub, VIDEO_SIGNALS_PER_DEVICE, type HubOptions } from "./hub";
import { keyId } from "./matches";
import { Store } from "./store";

const HOME = "a=candidate:1 1 udp 2122 192.168.7.7 5000 typ host";
const OUTSIDE = "a=candidate:2 1 udp 2122 84.22.1.9 5000 typ host";
const sdp = `v=0\r\n${HOME}\r\n`;
const offer = { kind: "offer", call: "a1", sdp };
const answer = { kind: "answer", call: "a1", sdp };

function setup(options: HubOptions = { video: true }) {
  const clock = { now: 1_000_000 };
  const hub = new Hub(new Store(":memory:"), { now: () => clock.now, burst: 1e9, roomBurst: 1e9, ...options });
  const newRoom = () => {
    const room = hub.createRoom();
    return { room, enter: (role: Role, more?: Parameters<typeof device>[2]) => device(room, role, more) };
  };
  const device = (
    room: string,
    role: Role,
    o: { waiting?: () => number; mayPassOn?: () => boolean; key?: string } = {},
  ) => {
    const inbox: ServerMessage[] = [];
    // A copy, as over a connection: the server's own objects change afterwards.
    const conn = {
      send: (m: unknown) => void inbox.push(JSON.parse(JSON.stringify(m)) as ServerMessage),
      close: () => {},
    };
    const s = hub.open({ ...conn, ...(o.waiting && { waiting: o.waiting }) }, undefined, o.mayPassOn);
    const send = (m: object) => s.message(JSON.stringify(m));
    send({ type: "hello", protocol: PROTOCOL_VERSION, room, role, ...(o.key && { key: o.key }) });
    const { clientId } = inbox.find((m) => m.type === "welcome")!;
    return {
      id: clientId,
      inbox,
      send,
      leave: () => s.close(),
      raw: (text: string) => s.message(text),
      status: (more: object = {}, status = "watching") => send({ type: "camera.status", status, ...more }),
      signal: (to: string, data: unknown) => send({ type: "video.signal", to, data }),
      /** What reached this device. */
      signals: () => inbox.filter((m) => m.type === "video.signal"),
      errors: () => inbox.filter((m) => m.type === "error"),
      /** Whose camera is for the TV, as everyone here sees it. */
      shown: () => {
        const last = inbox.filter((m) => m.type === "members").at(-1)!;
        return last.members.filter((m) => m.camera?.video).map((m) => m.clientId);
      },
    };
  };
  const { room, enter } = newRoom();
  return { hub, clock, room, enter, newRoom };
}

/** A phone that shows its camera, and a TV. */
function pair(options?: HubOptions) {
  const s = setup(options);
  const [phone, tv] = [s.enter("camera"), s.enter("scoreboard")];
  phone.status({ video: true });
  return { ...s, phone, tv };
}

describe("which camera is for the TV", () => {
  it("is told to everyone once, also to who joins later", () => {
    const { phone, tv, enter } = pair();
    expect(tv.shown()).toEqual([phone.id]);
    expect(enter("remote").shown()).toEqual([phone.id]);
    const n = tv.inbox.length;
    phone.status({ video: true });
    expect(tv.inbox).toHaveLength(n);
    phone.status({ video: true, pictures: true });
    expect(tv.inbox.at(-1)).toMatchObject({ type: "members" });
    expect(tv.shown()).toEqual([phone.id]);
    phone.status();
    expect(tv.shown()).toEqual([]);
  });

  it("is the phone that began last, also while the other one still says it", () => {
    const { phone, tv, enter } = pair();
    const second = enter("camera");
    second.status();
    expect(tv.shown()).toEqual([phone.id]);
    second.status({ video: true });
    expect(tv.shown()).toEqual([second.id]);
    phone.status({ video: true });
    expect(tv.shown()).toEqual([second.id]);
    phone.signal(tv.id, offer);
    expect(tv.signals()).toEqual([]);
    // When that one stops, the other doesn't take over by itself. Nobody chose that.
    second.status();
    phone.status({ video: true });
    expect(tv.shown()).toEqual([]);
    phone.status();
    phone.status({ video: true });
    expect(tv.shown()).toEqual([phone.id]);
  });

  it("is free again when that phone leaves or no longer counts", () => {
    const { phone, tv, enter } = pair();
    phone.status({ video: true }, "off");
    expect(tv.shown()).toEqual([]);
    tv.signal(phone.id, answer);
    expect(phone.signals()).toEqual([]);
    const second = enter("camera");
    second.status({ video: true });
    second.leave();
    expect(tv.shown()).toEqual([]);
    const third = enter("camera");
    third.status({ video: true });
    expect(tv.shown()).toEqual([third.id]);
  });

  it("is known in time when the room is busy", () => {
    const s = setup({ video: true, roomBurst: 4, roomCommandsPerSecond: 1 });
    const [phone, tv] = [s.enter("camera"), s.enter("scoreboard")];
    phone.status();
    for (let i = 0; i < 6; i++)
      tv.send({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 501 } });
    phone.status({ video: true });
    expect(tv.shown()).toEqual([]);
    // It can already connect, and the news follows with a next status.
    phone.signal(tv.id, offer);
    expect(tv.signals()).toHaveLength(1);
    s.clock.now += 5000;
    phone.status({ video: true });
    expect(tv.shown()).toEqual([phone.id]);
  });
});

describe("what people see in a busy room", () => {
  const busy = () => {
    const s = setup({ video: true, roomBurst: 8, roomCommandsPerSecond: 1 });
    const tv = s.enter("scoreboard");
    return {
      ...s,
      tv,
      /** Nothing is left for news about cameras. */
      drain: () => {
        for (let i = 0; i < 12; i++)
          tv.send({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 501 } });
      },
      /** Whether the server passes on what this phone sends. */
      isPassedOn: (phone: ReturnType<typeof s.enter>) => {
        s.clock.now += 60_000;
        const n = tv.signals().length;
        phone.signal(tv.id, offer);
        return tv.signals().length > n;
      },
    };
  };

  it.each(["turned it on and off", "turned it on and left"])(
    "is what the server uses, also when a second phone %s before anyone heard of it",
    (what) => {
      const s = busy();
      const [a, b] = [s.enter("camera"), s.enter("camera")];
      b.status();
      a.status({ video: true });
      expect(s.tv.shown()).toEqual([a.id]);
      s.drain();
      b.status({ video: true });
      if (what.endsWith("left")) b.leave();
      else b.status();
      s.clock.now += 5000;
      a.status({ video: true });
      expect(s.tv.shown()).toEqual([a.id]);
      expect(s.isPassedOn(a)).toBe(true);
    },
  );

  it("corrects itself with the next status, after whatever happened", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let round = 0; round < 300; round++) {
      const s = busy();
      let phones = [0, 1, 2].map(() => ({ ...s.enter("camera"), on: false }));
      for (const p of phones) p.status();
      for (let step = 0; step < 12; step++) {
        const p = phones[random(phones.length)]!;
        const what = random(6);
        if (what === 0) s.drain();
        else if (what === 1) s.clock.now += random(4000);
        else if (what === 2 && phones.length > 1) {
          p.leave();
          phones = phones.filter((o) => o !== p);
        } else {
          p.on = what === 3 ? p.on : !p.on;
          p.status(p.on ? { video: true } : {});
        }
      }
      s.clock.now += 60_000;
      // One status of any camera is enough.
      phones[0]!.status(phones[0]!.on ? { video: true } : {});
      const used = phones.filter(s.isPassedOn).map((p) => p.id);
      expect(s.tv.shown(), `round ${round}`).toEqual(used);
      expect(phones.filter((p) => used.includes(p.id) && !p.on)).toEqual([]);
    }
  });
});

describe("a message about the video", () => {
  it("goes to the one device it is for, in the same room, without outside addresses", () => {
    const { phone, tv, enter, newRoom } = pair();
    const others = [enter("scoreboard"), enter("remote"), enter("camera")];
    const elsewhere = newRoom().enter("scoreboard");
    phone.signal(tv.id, { ...offer, sdp: `v=0\r\n${HOME}\r\n${OUTSIDE}\r\n`, more: "x" });
    expect(tv.signals()).toEqual([{ type: "video.signal", from: phone.id, data: offer }]);
    tv.signal(phone.id, answer);
    expect(phone.signals()).toEqual([{ type: "video.signal", from: tv.id, data: answer }]);
    phone.signal(elsewhere.id, offer);
    for (const device of [...others, elsewhere]) expect(device.signals()).toEqual([]);
    for (const device of [phone, tv]) expect(device.errors()).toEqual([]);
  });

  it("only goes between the phone that shows its camera and a screen", () => {
    const { phone, tv, enter } = pair();
    const [remote, camera, screen] = [enter("remote"), enter("camera"), enter("scoreboard")];
    camera.status();
    const all = { phone, tv, remote, camera, screen };
    for (const [from, device] of Object.entries(all))
      for (const [to, target] of Object.entries(all))
        for (const data of [
          offer,
          answer,
          { kind: "stops", call: "a1", reason: "slow" },
          { kind: "shows", call: "a1", on: true },
        ]) {
          const before = target.signals().length;
          device.signal(target.id, data);
          const isScreen = (name: string) => name === "tv" || name === "screen";
          const isRight =
            data.kind === "offer" || data.kind === "stops"
              ? from === "phone" && isScreen(to)
              : isScreen(from) && to === "phone";
          expect(target.signals().length - before, `${data.kind} from ${from} to ${to}`).toBe(isRight ? 1 : 0);
        }
    tv.leave();
    phone.signal(tv.id, offer);
    expect(phone.errors()).toEqual([]);
  });

  it("is limited for each device, and never at the cost of a dart", () => {
    const { phone, tv, clock } = pair({ video: true, roomBurst: 6, roomCommandsPerSecond: 0.001 });
    tv.send({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 501 } });
    for (let i = 0; i < 50; i++) phone.signal(tv.id, offer);
    expect(tv.signals()).toHaveLength(VIDEO_SIGNALS_PER_DEVICE);
    // The page would hold back its darts at an error about too many messages.
    expect(phone.errors()).toEqual([]);
    tv.signal(phone.id, answer);
    expect(phone.signals()).toHaveLength(1);
    phone.send({ type: "throw", dart: { segment: "T20" } });
    expect(phone.inbox.at(-1)).toMatchObject({ type: "state", game: { summary: { scores: [441] } } });
    clock.now += 60_000;
    phone.signal(tv.id, offer);
    expect(tv.signals()).toHaveLength(VIDEO_SIGNALS_PER_DEVICE + 1);
  });

  it("isn't passed on for an address that sends too many, or to a device that doesn't read", () => {
    const s = setup();
    let [allowed, waiting] = [true, 0];
    const phone = s.enter("camera", { mayPassOn: () => allowed });
    const tv = s.enter("scoreboard", { waiting: () => waiting });
    phone.status({ video: true });
    const isPassedOn = () => {
      const n = tv.signals().length;
      phone.signal(tv.id, offer);
      return tv.signals().length > n;
    };
    expect(isPassedOn()).toBe(true);
    allowed = false;
    expect(isPassedOn()).toBe(false);
    [allowed, waiting] = [true, 64 * 1024 + 1];
    expect(isPassedOn()).toBe(false);
    waiting = 0;
    expect(isPassedOn()).toBe(true);
  });

  it("does nothing when the server has it turned off, as it is by itself", () => {
    for (const options of [{}, { video: false }]) {
      const { phone, tv } = pair(options);
      phone.signal(tv.id, offer);
      expect(tv.signals()).toEqual([]);
      expect(tv.shown()).toEqual([]);
      expect(tv.inbox[0]).not.toHaveProperty("video");
    }
    expect(pair().tv.inbox[0]).toMatchObject({ type: "welcome", video: true });
    for (const [value, on] of [
      [undefined, true],
      ["", true],
      ["TRUE", true],
      ["false", false],
      ["off", false],
    ] as const)
      expect(loadConfig({ CAMERA_ON_TV: value }).cameraOnTv).toBe(on);
    expect(() => loadConfig({ CAMERA_ON_TV: "flase" })).toThrow("CAMERA_ON_TV must be true or false");
  });
});

describe("in a match between two homes", () => {
  const KEYS = ["key-of-ann-0123456", "key-of-bob-0123456", "key-of-guest-01234"] as const;
  const boards = [
    { board: 1, name: "Ann's board" },
    { board: 2, name: "Bob's board" },
  ];
  /** Each home has a TV and a phone that shows its camera, first Ann's. */
  const match = () => {
    let clients = 0;
    const ids = { guest: keyId(KEYS[2]) };
    const s = setup({
      ...{ video: true, ids: { client: () => `c${clients++}`, game: () => "g" } },
      matches: {
        boards: () => boards,
        boardOf: (_room, key) => [undefined, 1, 2, 2][KEYS.findIndex((k) => k === key) + 1],
        ...{
          addKey: () => null,
          letIn: () => null,
          guest: () => undefined,
          isWhose: (key) => (key === ids.guest ? ("guest" as const) : ("theirs" as const)),
          guestIs: () => undefined,
          accept: () => false,
          takeOut: () => false,
          awayAt: () => null,
          isAtHome: () => false,
          waitingAt: () => null,
          homeOf: () => null,
          goesHome: () => false,
          seen: () => undefined,
          isClosed: () => false,
        },
      },
    });
    const home = (key: string) => {
      const [tv, phone] = [s.enter("scoreboard", { key }), s.enter("camera", { key })];
      phone.status({ video: true });
      return { tv, phone };
    };
    const [ann, bob] = [home(KEYS[0]), home(KEYS[1])];
    return { ...s, ann, bob, ids };
  };

  it("says at which board each device is, and to no one without the right key", () => {
    const { ann, bob, enter } = match();
    const boardIn = (d: typeof ann.tv) => d.inbox.find((m) => m.type === "welcome")!.board;
    expect([boardIn(ann.tv), boardIn(bob.phone)]).toEqual([1, 2]);
    const others = [enter("remote"), enter("remote", { key: "key-of-nobody-01234" })];
    expect(others.map(boardIn)).toEqual([undefined, undefined]);
    const last = bob.tv.inbox.filter((m) => m.type === "members").at(-1)!;
    expect(last.boards).toEqual(boards);
    expect(last.members.map((m) => m.board)).toEqual([1, 1, 2, 2, undefined, undefined]);
  });

  it("each board has a picture of its own, and the other home never hears of it", () => {
    const { ann, bob } = match();
    expect(ann.tv.shown()).toEqual([ann.phone.id]);
    expect(bob.tv.shown()).toEqual([bob.phone.id]);
    // A stop in one home changes nothing in the other.
    bob.phone.status();
    expect(bob.tv.shown()).toEqual([]);
    expect(ann.tv.shown()).toEqual([ann.phone.id]);
    ann.phone.signal(ann.tv.id, offer);
    expect(ann.tv.signals()).toHaveLength(1);
    ann.tv.signal(ann.phone.id, answer);
    expect(ann.phone.signals()).toHaveLength(1);
  });

  it("no address of one home goes to the other, whoever asks", () => {
    const { ann, bob, enter } = match();
    const guest = { tv: enter("scoreboard"), phone: enter("camera") };
    guest.phone.status({ video: true });
    expect(guest.tv.shown()).toEqual([]);
    const homes = [ann, bob, guest];
    for (const from of homes)
      for (const to of homes) {
        if (from === to && from !== guest) continue;
        from.phone.signal(to.tv.id, offer);
        from.tv.signal(to.phone.id, answer);
      }
    for (const { tv, phone } of homes) expect([...tv.signals(), ...phone.signals()]).toEqual([]);
    expect(JSON.stringify(homes.flatMap((h) => [...h.tv.inbox, ...h.phone.inbox]))).not.toContain("192.168");
  });

  it("nor to a device that Ann let in at Bob's board, as long as nobody there said that it is theirs", () => {
    const { bob, enter, ids } = match();
    const guest = { tv: enter("scoreboard", { key: KEYS[2] }), phone: enter("camera", { key: KEYS[2] }) };
    guest.phone.status({ video: true });
    expect([guest.tv.shown(), bob.tv.shown()]).toEqual([[], [bob.phone.id]]);
    bob.phone.signal(guest.tv.id, offer);
    guest.tv.signal(bob.phone.id, answer);
    guest.phone.signal(bob.tv.id, offer);
    for (const d of [guest.tv, bob.phone, bob.tv]) expect(d.signals()).toEqual([]);
    ids.guest = "";
    guest.tv.send({ type: "ping" });
    expect(guest.tv.shown()).toEqual([bob.phone.id]);
    bob.phone.signal(guest.tv.id, offer);
    expect(guest.tv.signals()).toHaveLength(1);
  });

  it("tells nothing about a camera to who only asks about the room", () => {
    const { hub, room, enter } = match();
    enter("camera").status({ pictures: true });
    expect(hub.roomInfo(room)!.members.some((m) => m.camera)).toBe(false);
  });

  it("the other home gets the same messages with and without a picture, and whatever else that camera says", () => {
    const heard = (isUsed: boolean) => {
      const { ann, bob, enter } = match();
      const guest = enter("scoreboard");
      const says = (more: object, status?: string) => void (isUsed && ann.phone.status(more, status));
      says({});
      says({ video: true });
      if (isUsed) ann.phone.signal(ann.tv.id, offer);
      says({ video: true, pictures: true });
      says({ video: true, doubtsTwenty: true }, "no-board");
      says({}, "off");
      says({ video: true });
      const config = { kind: "x01", players: ["Ann", "Bob"], startScore: 501 };
      ann.phone.send({ type: "throw", dart: { segment: "S1" } });
      bob.tv.send({ type: "game.start", config });
      return [bob.tv, bob.phone, guest].map((d) => d.inbox.map((m) => (m.type === "welcome" ? "welcome" : m)));
    };
    expect(heard(true)).toEqual(heard(false));
  });
});

describe("on a running server", () => {
  const cleanUp: (() => unknown)[] = [];
  afterEach(async () => {
    for (const work of cleanUp.splice(0).reverse()) await work();
  });

  async function start(options: Partial<AppOptions> = {}) {
    const dir = mkdtempSync(join(tmpdir(), "knurl-video-"));
    const store = new Store(join(dir, "knurl.db"));
    const logged: string[] = [];
    const app = await buildApp({
      store,
      cameraOnTv: true,
      logger: { level: "trace", stream: { write: (line: string) => void logged.push(line) } },
      ...options,
    });
    cleanUp.push(
      () => rmSync(dir, { recursive: true, force: true }),
      () => store.close(),
      () => app.close(),
    );
    await app.listen({ port: 0, host: "127.0.0.1" });
    const { port } = app.server.address() as AddressInfo;
    const newRoom = async () => (await app.inject({ method: "POST", url: "/api/rooms" })).json<{ code: string }>().code;
    const enter = async (room: string, role: Role, address = "203.0.113.1") => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { "x-forwarded-for": address } });
      const got: ServerMessage[] = [];
      let closed = false;
      socket.on("message", (data: Buffer) => got.push(JSON.parse(data.toString()) as ServerMessage));
      socket.on("close", () => (closed = true));
      await new Promise((r) => socket.once("open", r));
      const send = (m: object) => socket.send(JSON.stringify(m));
      send({ type: "hello", protocol: PROTOCOL_VERSION, room, role });
      await expect.poll(() => got.some((m) => m.type === "state")).toBe(true);
      const id = got.find((m) => m.type === "welcome")!.clientId;
      const signals = () => got.filter((m) => m.type === "video.signal").length;
      /** Until the server has handled everything that was sent before this. */
      const settled = async () => {
        const n = got.filter((m) => m.type === "pong").length;
        send({ type: "ping" });
        await expect.poll(() => got.filter((m) => m.type === "pong").length).toBeGreaterThan(n);
      };
      return { id, got, send, socket, signals, settled, closed: () => closed };
    };
    const files = () =>
      readdirSync(dir)
        .map((f) => readFileSync(join(dir, f), "latin1"))
        .join("");
    return { app, logged, newRoom, enter, files };
  }

  it("keeps nothing of it: not in the database, the log or what the server tells about a room", async () => {
    const s = await start();
    const room = await s.newRoom();
    const [phone, tv] = [await s.enter(room, "camera"), await s.enter(room, "scoreboard")];
    phone.send({ type: "camera.status", status: "watching", video: true });
    phone.send({
      type: "video.signal",
      to: tv.id,
      data: { ...offer, call: "secretcall", sdp: `${sdp}a=ice-pwd:notkept\r\n` },
    });
    await expect.poll(tv.signals).toBe(1);
    // Odd ones aren't logged either.
    phone.send({ type: "video.signal", to: tv.id, data: { kind: "offer", call: "secretcall", sdp: "x 192.168.7.7" } });
    tv.send({ type: "video.signal", to: phone.id, data: answer });
    await expect.poll(phone.signals).toBe(1);
    tv.send({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 501 } });
    await tv.settled();
    const info = (await s.app.inject({ url: `/api/rooms/${room}` })).body;
    expect(info).toContain('"video":true');
    expect(s.files()).toContain("Ann");
    for (const text of [s.logged.join(""), s.files(), info])
      for (const secret of ["192.168.7.7", "notkept", "secretcall", "v=0"]) expect(text).not.toContain(secret);
  });

  it("goes on with a game whatever a device sends", async () => {
    const s = await start();
    const room = await s.newRoom();
    const [tv, remote] = [await s.enter(room, "scoreboard"), await s.enter(room, "remote", "203.0.113.2")];
    remote.send({ type: "game.start", config: { kind: "x01", players: ["Ann"], startScore: 501 } });
    const deep = "[".repeat(7000) + "]".repeat(7000);
    const odd = [
      "null",
      "1",
      "[]",
      '""',
      "{}",
      deep,
      `{"kind":${deep}}`,
      '{"kind":"__proto__"}',
      '{"kind":"offer","call":"a","sdp":{}}',
    ];
    const texts = odd.flatMap((data) => [
      `{"type":"video.signal","to":"${tv.id}","data":${data}}`,
      `{"type":"video.signal","to":${data},"data":${JSON.stringify(offer)}}`,
      `{"type":"camera.status","status":"watching","video":${data}}`,
    ]);
    texts.push(
      '{"type":"video.signal"}',
      '{"type":"video.signal","to":"__proto__","data":{"kind":"resumes","call":"a"}}',
    );
    for (let i = 0; i < texts.length; i += 10) {
      const phone = await s.enter(room, "camera", `198.51.100.${i}`);
      phone.send({ type: "camera.status", status: "watching", video: true });
      for (const text of texts.slice(i, i + 10)) phone.socket.send(text);
      await phone.settled();
      expect(phone.closed()).toBe(false);
      phone.socket.close();
    }
    expect(tv.signals()).toBe(0);
    remote.send({ type: "throw", dart: { segment: "T20" } });
    await expect.poll(() => remote.got.filter((m) => m.type === "state").at(-1)!.game?.summary.scores).toEqual([441]);
    expect(s.logged.join("")).not.toContain("failed to handle");
  });

  it("holds no more than a little for a TV that doesn't read, and limits one address over all its devices", async () => {
    const s = await start({ hub: { burst: 1e9 } });
    const big = { ...offer, sdp: `v=0\r\n${"a=x-long\r\n".repeat(1150)}` };
    let sent = 0;
    // Six phones at one address, each in a room of its own.
    for (let i = 0; i < 6; i++) {
      const room = await s.newRoom();
      const [phone, tv] = [await s.enter(room, "camera"), await s.enter(room, "scoreboard", "203.0.113.99")];
      phone.send({ type: "camera.status", status: "watching", video: true });
      for (let k = 0; k < 30; k++) phone.send({ type: "video.signal", to: tv.id, data: offer });
      await phone.settled();
      await tv.settled();
      sent += tv.signals();
    }
    expect(sent).toBe(100);

    const room = await s.newRoom();
    const tv = await s.enter(room, "scoreboard", "203.0.113.50");
    tv.socket.pause();
    const waiting = () => Math.max(...[...s.app.websocketServer.clients].map((c) => c.bufferedAmount));
    // Many phones, one after the other, each from another address.
    for (let i = 0; i < 15; i++) {
      const phone = await s.enter(room, "camera", `198.51.${100 + i}.1`);
      phone.send({ type: "camera.status", status: "watching", video: true });
      for (let k = 0; k < 20; k++) phone.send({ type: "video.signal", to: tv.id, data: big });
      await phone.settled();
      phone.socket.close();
      await expect.poll(phone.closed).toBe(true);
    }
    expect(waiting()).toBeLessThan(150_000);
    tv.socket.terminate();
  }, 30_000);
});
