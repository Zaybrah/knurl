/** Throwing for the bull before a game, through the hub: phones, screens, cameras and more than one server. */
import { PROTOCOL_VERSION, type ClientMessageInput, type ServerMessage } from "@knurl/protocol";
import { segmentAt } from "@knurl/rules";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BULL_MS, Hub, type HubOptions } from "../hub";
import { Store } from "../store";
import { reportsOf, type Reading, type SimulatedCamera, type Thrown } from "./simulated";
import { SETTLE_MS } from "./visit-merge";

type State = Extract<ServerMessage, { type: "state" }>;
type Config = Extract<ClientMessageInput, { type: "game.start" }>["config"];
type Role = "remote" | "scoreboard" | "camera";

beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => void vi.useRealTimers());

const wait = (ms: number) => void vi.advanceTimersByTime(ms);
const match = (...players: string[]): Config => ({ kind: "x01", players, startScore: 501, bull: true });
const GENEROUS = { burst: 1e9, roomBurst: 1e9 };

function setup(options: HubOptions = {}) {
  const store = new Store(":memory:");
  const server = () => new Hub(store, { ...GENEROUS, ...options });
  let hub = server();
  const room = hub.createRoom();
  let ops = 0;
  const join = (role: Role = "remote", at = hub) => {
    const inbox: ServerMessage[] = [];
    const open = (to: Hub) => {
      const s = to.open({ send: (m) => inbox.push(m as ServerMessage), close: () => {} });
      s.message(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room, role }));
      return s;
    };
    let session = open(at);
    const send = (m: object) => {
      const from = inbox.length;
      session.message(JSON.stringify(m));
      return inbox.slice(from).find((a) => a.type === "error");
    };
    const state = () => inbox.filter((m): m is State => m.type === "state").at(-1)!;
    const bull = () => state().bull!;
    return {
      inbox,
      send,
      state,
      bull,
      start: (config: Config) => send({ type: "game.start", config }),
      says: (does: string, player?: number, round = bull().round) =>
        send({ type: "bull", bull: bull().id, round, does, ...(player !== undefined && { player }) }),
      leaves: () => session.close(),
      comes: (to = hub) => void (session = open(to)),
      /** Of the game that follows, or null while there is none. */
      players: () => state().game?.config.players ?? null,
    };
  };
  const camera = (name = "cam", at = hub) => {
    const device = join("camera", at);
    let visit = 0;
    let nth = 0;
    const place = () => ({ game: device.bull().id, turn: device.bull().round, darts: 0 });
    const post = (m: object, expected: object = place()) => {
      const op = `op${ops++}`;
      device.send({ ...m, id: op, op, expect: expected });
      const answer = device.inbox.find((a) => a.type === "ack" && a.op === op);
      return answer?.type === "ack" ? (answer.result ?? "done") : "no answer";
    };
    const says = (status: string, more: object = {}) =>
      void device.send({ type: "camera.status", status, view: name, measuresBull: true, ...more });
    let timer: ReturnType<typeof setInterval> | undefined;
    const self = {
      ...device,
      says,
      /** As the page does: at once, and every 3 seconds. */
      watches: () => {
        clearInterval(timer);
        says("watching");
        timer = setInterval(() => says("watching"), 3000);
      },
      stops: (status?: string) => {
        clearInterval(timer);
        if (status) says(status);
      },
      sees: (x: number, y = 0, more: { expect?: object; confidence?: number } = {}) => {
        const dart = { segment: segmentAt(x, y), x, y, confidence: more.confidence ?? 0.9 };
        const view = { id: name, visit, dart: ++nth, seq: device.state().seq };
        return post({ type: "throw", source: "knurl-onnx", dart, view }, more.expect);
      },
      seesOut: (expected?: object) => {
        const view = { id: name, visit: visit++, seq: device.state().seq };
        nth = 0;
        return post({ type: "takeout", view }, expected);
      },
    };
    self.watches();
    return self;
  };
  return { store, room, join, camera, hub: () => hub, restart: () => (hub = server()), server };
}

/** With a camera that sees the board. */
function watching(...players: string[]) {
  const all = setup();
  const tv = all.join("scoreboard");
  const cam = all.camera();
  tv.start(match(...players));
  return { ...all, tv, cam };
}

/** With a camera that has seen a dart of each of them, so far from the middle. */
function measured(...mm: number[]) {
  const all = watching(...["Ann", "Bob", "Cas"].slice(0, mm.length));
  const { cam } = all;
  // Not in the same direction: two darts in one place are hard to tell apart.
  for (const [i, d] of mm.entries()) {
    wait(6000);
    cam.sees(i % 2 ? -d : d);
  }
  return all;
}

describe("without a camera", () => {
  it("one tap says who starts, and the game begins 5 seconds later with that one first", () => {
    const { join, store, room } = setup();
    const [phone, tv] = [join(), join("scoreboard")];
    phone.start(match("Ann", "Bob", "Cas"));
    expect(tv.state().game).toBeNull();
    expect(tv.bull()).toMatchObject({ round: 0, throwers: [0, 1, 2], measures: false, distances: [null, null, null] });
    expect(tv.bull().up).toBeUndefined();
    phone.says("starts", 1);
    expect(tv.bull()).toMatchObject({ starts: 1, distances: [null, null, null] });
    expect(tv.bull().measured).toBeUndefined();
    wait(BULL_MS.read - 1);
    expect(tv.players()).toBeNull();
    wait(1);
    expect(tv.players()).toEqual(["Bob", "Cas", "Ann"]);
    expect(tv.state().bull).toBeUndefined();
    expect(tv.state().game!.turns).toEqual([[]]);
    // Only the game itself is saved, and nothing of what came before it.
    expect(store.roomGames(room)).toHaveLength(1);
    expect(store.currentBull(room)).toBeUndefined();
  });

  it("another name changes it, and the 5 seconds begin again", () => {
    const { join } = setup();
    const phone = join();
    phone.start(match("Ann", "Bob"));
    phone.says("starts", 0);
    wait(4000);
    phone.says("starts", 1);
    wait(4000);
    // Also when somebody says the same again.
    phone.says("starts", 1);
    wait(4000);
    expect(phone.players()).toBeNull();
    wait(1000);
    expect(phone.players()).toEqual(["Bob", "Ann"]);
  });

  it("Skip begins at once with the first one, and Start now with the one who was closest", () => {
    const { join } = setup();
    const phone = join();
    phone.start(match("Ann", "Bob"));
    expect(phone.says("now")).toMatchObject({ code: "game-moved" });
    phone.says("skip");
    expect(phone.players()).toEqual(["Ann", "Bob"]);
    phone.start(match("Ann", "Bob"));
    phone.says("starts", 1);
    // Pressed just before somebody else tapped a name.
    expect(phone.says("skip")).toMatchObject({ code: "game-moved" });
    expect(phone.bull().starts).toBe(1);
    phone.says("now");
    expect(phone.players()).toEqual(["Bob", "Ann"]);
  });

  it("refuses what is too late, for another round, or about nobody", () => {
    const { join } = setup();
    const [phone, other] = [join(), join("camera")];
    phone.start(match("Ann", "Bob"));
    expect(phone.says("starts", 1, 1)).toMatchObject({ code: "game-moved" });
    expect(phone.says("starts", 2)).toMatchObject({ code: "invalid-config" });
    expect(phone.says("starts")).toMatchObject({ code: "invalid-config" });
    expect(phone.says("again")).toMatchObject({ code: "game-moved" });
    expect(phone.bull().starts).toBeUndefined();
    const late = { type: "bull", bull: phone.bull().id, round: 0, does: "starts", player: 1 };
    other.says("skip");
    expect(phone.send(late)).toMatchObject({ code: "game-moved" });
    expect(phone.players()).toEqual(["Ann", "Bob"]);
  });

  it("a page that doesn't know about it can't start, end or change anything", () => {
    const { join } = setup();
    const [phone, old] = [join(), join()];
    phone.start(match("Ann", "Bob"));
    const start = { type: "game.start", config: { kind: "x01", players: ["Cas"], startScore: 301 } };
    for (const m of [start, { type: "game.abandon" }, { type: "undo" }, { type: "takeout" }])
      expect(old.send(m)).toMatchObject({ code: "game-moved", message: expect.stringContaining("Reload") as string });
    const dart = { type: "throw", dart: { segment: "T20" } };
    expect(old.send(dart)).toMatchObject({ code: "game-moved" });
    // What a phone kept for the last game, while it had no connection: that page is up to date.
    const kept = { ...dart, expect: { game: "g_before", turn: 3, darts: 1 } };
    expect(old.send(kept)).toMatchObject({
      code: "game-moved",
      message: expect.not.stringContaining("Reload") as string,
    });
    // Two people pressed Start.
    expect(old.start(match("Ann", "Bob"))?.message).not.toContain("Reload");
    expect(phone.bull().starts).toBeUndefined();
    expect(old.players()).toBeNull();
  });

  it.each(["at once", "after a name was tapped"])("back to the setup keeps the names and settings: %s", (when) => {
    const { join, store, room } = setup();
    const [phone, tv] = [join(), join("scoreboard")];
    phone.start(match("Ann", "Bbo"));
    const { config } = tv.bull();
    if (when !== "at once") phone.says("starts", 1);
    const late = { type: "bull", bull: phone.bull().id, round: 0, does: "starts", player: 1 };
    phone.says("setup");
    expect(tv.state()).toMatchObject({ game: null, setup: config });
    expect(tv.state().bull).toBeUndefined();
    expect(tv.send(late)).toMatchObject({ code: "game-moved" });
    wait(60_000);
    expect(tv.players()).toBeNull();
    expect(store.roomGames(room)).toEqual([]);
    // Also for who comes in later, until something begins.
    expect(join().state()).toMatchObject({ setup: config });
    phone.start(match("Ann", "Bob"));
    expect(tv.bull().config.players).toEqual(["Ann", "Bob"]);
    expect(tv.state().setup).toBeUndefined();
    phone.says("setup");
    phone.start({ kind: "x01", players: ["Ann"], startScore: 501 });
    expect(tv.state().setup).toBeUndefined();
    phone.send({ type: "game.abandon" });
    expect(tv.state().setup).toBeUndefined();
    expect(join().state().setup).toBeUndefined();
  });

  it("an unfinished game ends when it begins", () => {
    const { join, store, room } = setup();
    const phone = join();
    phone.start({ kind: "x01", players: ["Ann"], startScore: 501 });
    phone.start(match("Ann", "Bob"));
    expect(store.roomGames(room).map((g) => g.status)).toEqual(["abandoned"]);
  });
});

describe("with a camera", () => {
  it("measures one dart after the other, and says who throws", () => {
    const { tv, cam } = watching("Ann", "Bob");
    expect(tv.bull()).toMatchObject({ measures: true, up: 0, distances: [null, null] });
    wait(6000);
    expect(cam.sees(31)).toBe("done");
    expect(tv.bull()).toMatchObject({ up: 1, distances: [31, null] });
    wait(6000);
    cam.sees(-12);
    expect(tv.bull()).toMatchObject({ distances: [31, 12] });
    expect(tv.bull().up).toBeUndefined();
    wait(SETTLE_MS);
    expect(tv.bull()).toMatchObject({ starts: 1, measured: true, distances: [31, 12] });
  });

  it("the game begins once the darts are out, but people can read who starts first", () => {
    const { tv, cam } = measured(31, 12);
    wait(SETTLE_MS + 1000);
    cam.seesOut();
    wait(3999);
    expect(tv.players()).toBeNull();
    wait(1);
    expect(tv.players()).toEqual(["Bob", "Ann"]);
  });

  it("darts that somebody took out before it was decided are out", () => {
    const { tv, cam } = measured(31, 12);
    wait(1000);
    cam.seesOut();
    wait(1000 + BULL_MS.read);
    expect(tv.players()).toEqual(["Bob", "Ann"]);
  });

  it("a dart after that has to come out as well", () => {
    const { tv, cam } = watching("Ann", "Bob");
    wait(6000);
    cam.sees(31);
    cam.seesOut();
    wait(6000);
    cam.sees(-12);
    wait(SETTLE_MS + BULL_MS.read + 1000);
    expect(tv.bull().starts).toBe(1);
    cam.seesOut();
    wait(1);
    expect(tv.players()).toEqual(["Bob", "Ann"]);
  });

  it("a dart of the last game doesn't count, when another camera saw it and this one only now", () => {
    const { join, camera } = setup();
    const tv = join("scoreboard");
    const [first, second] = [camera("a"), camera("b")];
    tv.start({ kind: "x01", players: ["Ann", "Bob"], startScore: 501 });
    first.sees(20, 0, { expect: { game: tv.state().game!.id, turn: 0, darts: 0 } });
    tv.start(match("Ann", "Bob"));
    wait(1000);
    second.sees(20);
    expect(tv.bull()).toMatchObject({ up: 0, distances: [null, null] });
    second.sees(-60);
    expect(tv.bull()).toMatchObject({ up: 1, distances: [60, null] });
  });

  it("nor does it wait for longer than 20 seconds, and the old darts don't count", () => {
    const { tv, cam, camera } = measured(31, 12);
    const old = { game: tv.bull().id, turn: 0, darts: 0 };
    wait(SETTLE_MS + BULL_MS.dartsOut - 1);
    expect(tv.players()).toBeNull();
    wait(1);
    expect(tv.players()).toEqual(["Bob", "Ann"]);
    const now = { game: tv.state().game!.id, turn: 0, darts: 0 };
    // On its way when the game began, and another camera that sees one of them only now.
    expect(cam.sees(60, 0, { expect: old })).toBe("late");
    cam.stops();
    const second = camera("second");
    expect(second.sees(31, 0, { expect: now })).toBe("late");
    expect(tv.state().game!.turns).toEqual([[]]);
    // A new one is Bob's.
    wait(10_000);
    second.sees(0, -103, { expect: now });
    expect(tv.state().game!.turns).toMatchObject([[{ segment: "T20" }]]);
  });

  it("a dart of a round before that another camera sees only when the game has begun doesn't count", () => {
    const { tv, cam, camera } = measured(20, 24);
    const second = camera("second");
    wait(SETTLE_MS);
    tv.says("again");
    // Of that round too: it doesn't make people decide the next one.
    second.sees(-24);
    expect(tv.bull()).toMatchObject({ clears: "close", measures: true });
    tv.says("starts", 1);
    tv.says("now");
    const now = { game: tv.state().game!.id, turn: 0, darts: 0 };
    expect(second.sees(20, 0, { expect: now })).toBe("late");
    expect(tv.state().game!.turns).toEqual([[]]);
    // Beside them is a new one.
    expect(cam.sees(0, -103, { expect: now })).toBe("no answer");
    expect(tv.state().game!.turns).toMatchObject([[{ segment: "T20" }]]);
  });

  it("once the board is empty, a dart in the same place is a new one", () => {
    const { tv, cam, camera } = measured(20, 24);
    const second = camera("second");
    wait(SETTLE_MS);
    tv.says("again");
    cam.seesOut();
    wait(3000);
    second.sees(20);
    expect(tv.bull()).toMatchObject({ up: 1, distances: [20, null] });
  });

  it("nor does one that was thrown before the last ones were out", () => {
    const { tv, cam, camera } = measured(2, 5);
    const second = camera("second");
    wait(SETTLE_MS);
    expect(tv.bull().clears).toBe("bull");
    cam.sees(0, 100);
    tv.says("starts", 1);
    tv.says("now");
    const now = { game: tv.state().game!.id, turn: 0, darts: 0 };
    expect(second.sees(0, 100, { expect: now })).toBe("late");
    expect(tv.state().game!.turns).toEqual([[]]);
  });

  it("nor does one that came in while people decided", () => {
    const { tv, cam, camera } = watching("Ann", "Bob");
    const second = camera("second");
    cam.sees(31);
    wait(1500);
    cam.sees(-60);
    expect(tv.bull().measures).toBe(false);
    wait(6000);
    cam.sees(0, 100);
    tv.says("starts", 1);
    tv.says("now");
    const now = { game: tv.state().game!.id, turn: 0, darts: 0 };
    expect(second.sees(0, 100, { expect: now })).toBe("late");
    expect(tv.state().game!.turns).toEqual([[]]);
  });

  it("a tap goes before what it measured", () => {
    const { tv, cam } = measured(31, 12);
    wait(SETTLE_MS);
    tv.says("starts", 0);
    expect(tv.bull()).toMatchObject({ starts: 0, distances: [null, null] });
    cam.sees(5);
    expect(tv.bull().starts).toBe(0);
    wait(BULL_MS.read);
    expect(tv.players()).toEqual(["Ann", "Bob"]);
  });

  it("asks when two are almost equally close, and waits for an answer", () => {
    const { tv } = measured(20, 24);
    wait(SETTLE_MS);
    expect(tv.bull()).toMatchObject({ asks: [0, 1], distances: [20, 24] });
    wait(120_000);
    expect(tv.bull().asks).toEqual([0, 1]);
    tv.says("starts", 0);
    wait(BULL_MS.read);
    expect(tv.players()).toEqual(["Ann", "Bob"]);
  });

  it("only those two throw again, once their darts are out", () => {
    const { tv, cam } = measured(20, 90, 24);
    wait(SETTLE_MS);
    tv.says("again");
    expect(tv.bull()).toMatchObject({ round: 1, throwers: [0, 2], clears: "close", distances: [null, 90, null] });
    expect(tv.bull().up).toBeUndefined();
    wait(6000);
    cam.seesOut();
    expect(tv.bull().clears).toBeUndefined();
    expect(tv.bull().up).toBe(0);
    wait(6000);
    cam.sees(50);
    wait(6000);
    expect(tv.bull().up).toBe(2);
    cam.sees(-10);
    wait(SETTLE_MS);
    expect(tv.bull()).toMatchObject({ starts: 2, distances: [50, 90, 10] });
  });

  it("two in the bull throw again by themselves, and not first when the darts are out already", () => {
    const { tv, cam } = measured(2, 5);
    wait(1000);
    cam.seesOut();
    wait(1000);
    expect(tv.bull()).toMatchObject({ round: 1, up: 0 });
    expect(tv.bull().clears).toBeUndefined();
  });

  it("a dart that comes before the last ones are out leaves that round to people", () => {
    const { tv, cam } = measured(2, 5);
    wait(SETTLE_MS);
    expect(tv.bull().clears).toBe("bull");
    cam.sees(60);
    expect(tv.bull()).toMatchObject({ measures: false, distances: [null, null] });
    wait(60_000);
    expect(tv.bull().starts).toBeUndefined();
  });

  it("a dart of the round before doesn't count in the next one", () => {
    const { tv, cam } = measured(2, 5);
    const before = { game: tv.bull().id, turn: 0, darts: 0 };
    wait(SETTLE_MS);
    cam.seesOut();
    cam.sees(60, 0, { expect: before });
    expect(tv.bull()).toMatchObject({ up: 0, distances: [null, null] });
  });

  it("waits when it missed a dart, and never decides then", () => {
    const { tv, cam } = watching("Ann", "Bob", "Cas");
    wait(6000);
    cam.sees(31);
    wait(6000);
    cam.sees(-90);
    wait(600_000);
    expect(tv.bull()).toMatchObject({ measures: true, up: 2 });
    expect(tv.bull().starts).toBeUndefined();
  });

  it("asks when it saw a dart too many, also just after it said who starts", () => {
    const { tv, cam } = measured(31, 90);
    wait(SETTLE_MS);
    expect(tv.bull().starts).toBe(0);
    wait(3000);
    cam.sees(0, 12);
    expect(tv.bull()).toMatchObject({ asks: [0, 1] });
    expect(tv.bull().starts).toBeUndefined();
    const three = measured(31, 90, 60);
    three.cam.sees(0, 12);
    wait(SETTLE_MS);
    expect(three.tv.bull()).toMatchObject({ asks: [0, 1, 2] });
  });

  it("doesn't know whose two darts are that it sees at once", () => {
    const { tv, cam } = watching("Ann", "Bob");
    cam.sees(31);
    wait(SETTLE_MS - 1);
    cam.sees(-12);
    expect(tv.bull()).toMatchObject({ measures: false, distances: [null, null] });
    wait(60_000);
    expect(tv.bull().starts).toBeUndefined();
  });

  it("with four players people tap", () => {
    const { join, camera, store, room } = setup();
    const tv = join("scoreboard");
    const cam = camera();
    tv.start(match("Ann", "Bob", "Cas", "Dee"));
    expect(tv.bull().measures).toBe(false);
    cam.sees(31);
    expect(tv.bull().distances).toEqual([null, null, null, null]);
    expect(store.currentBull(room)!.log.darts).toEqual([]);
  });

  it("nor does a page that doesn't say that it can", () => {
    const { join, camera } = setup();
    const tv = join("scoreboard");
    const cam = camera();
    cam.stops();
    cam.says("watching", { measuresBull: undefined });
    wait(BULL_MS.away);
    tv.start(match("Ann", "Bob"));
    expect(tv.bull().measures).toBe(false);
  });

  it("nor on a test evening, and the game that follows is one of the test", () => {
    const started: string[] = [];
    const testEvenings = {
      state: () => "on" as const,
      turn: () => true,
      gameStarted: (game: string) => void started.push(game),
      isTest: (game: string) => started.includes(game),
    };
    const { join, camera } = setup({ testEvenings });
    const tv = join("scoreboard");
    const cam = camera();
    tv.start(match("Ann", "Bob"));
    expect(tv.bull().measures).toBe(false);
    cam.sees(31);
    expect(tv.bull().distances).toEqual([null, null]);
    tv.says("skip");
    expect(started).toEqual([tv.state().game!.id]);
  });
});

describe("when the camera is away", () => {
  it.each(["no-board", "off", "gone", "silent"])("%s: people tap for the rest of the round", (how) => {
    const { tv, cam } = watching("Ann", "Bob");
    wait(6000);
    cam.sees(31);
    cam.watches();
    cam.stops(how === "gone" || how === "silent" ? undefined : how);
    if (how === "gone") cam.leaves();
    const limit = how === "silent" ? 8000 : BULL_MS.away;
    wait(limit - 1);
    expect(tv.bull()).toMatchObject({ measures: true, distances: [31, null] });
    wait(1);
    expect(tv.bull()).toMatchObject({ measures: false, distances: [null, null] });
    // It is back, but nobody knows what it missed.
    if (how === "gone") cam.comes();
    cam.watches();
    cam.sees(-12);
    wait(60_000);
    expect(tv.bull()).toMatchObject({ measures: false, distances: [null, null] });
    expect(tv.bull().starts).toBeUndefined();
  });

  it("also when it is back before the server's timer, which can be late", () => {
    const { tv, cam } = watching("Ann", "Bob");
    wait(6000);
    cam.sees(31);
    cam.stops("no-board");
    vi.setSystemTime(Date.now() + BULL_MS.away);
    cam.watches();
    expect(tv.bull()).toMatchObject({ measures: false, distances: [null, null] });
  });

  it("for a moment only: it goes on", () => {
    const { tv, cam } = watching("Ann", "Bob");
    wait(6000);
    cam.sees(31);
    cam.stops("no-board");
    wait(BULL_MS.away - 1);
    cam.watches();
    cam.sees(-12);
    wait(SETTLE_MS);
    expect(tv.bull()).toMatchObject({ starts: 1 });
  });

  it("before the first dart: it measures as soon as it is there", () => {
    const { join, camera } = setup();
    const tv = join("scoreboard");
    tv.start(match("Ann", "Bob"));
    expect(tv.bull().measures).toBe(false);
    const cam = camera();
    expect(tv.bull()).toMatchObject({ measures: true, up: 0 });
    cam.stops("no-board");
    wait(20_000);
    expect(tv.bull().measures).toBe(false);
    cam.watches();
    expect(tv.bull()).toMatchObject({ measures: true, up: 0 });
  });
});

describe("two cameras", () => {
  const two = (...players: string[]) => {
    const all = setup();
    const tv = all.join("scoreboard");
    const [a, b] = [all.camera("a"), all.camera("b")];
    tv.start(match(...players));
    wait(6000);
    return { ...all, tv, a, b };
  };

  it("count a dart once, and what they make of it together is the distance", () => {
    const { tv, a, b } = two("Ann", "Bob");
    a.sees(30);
    wait(300);
    b.sees(36);
    expect(tv.bull()).toMatchObject({ up: 1, distances: [33, null] });
    wait(6000);
    b.sees(-60);
    wait(300);
    a.sees(-60);
    wait(SETTLE_MS);
    expect(tv.bull()).toMatchObject({ starts: 0, distances: [33, 60] });
  });

  it("people say it when they don't agree about a dart that matters", () => {
    const { tv, a, b } = two("Ann", "Bob");
    a.sees(30);
    wait(6000);
    a.sees(-50);
    wait(300);
    b.sees(-37);
    wait(SETTLE_MS);
    expect(tv.bull()).toMatchObject({ asks: [0, 1] });
  });

  it("goes on with the other one when one is gone", () => {
    const { tv, a, b } = two("Ann", "Bob");
    a.sees(30);
    wait(300);
    b.sees(30);
    a.stops();
    a.leaves();
    wait(20_000);
    expect(tv.bull()).toMatchObject({ measures: true, up: 1 });
    b.sees(-60);
    wait(SETTLE_MS);
    expect(tv.bull()).toMatchObject({ starts: 0 });
  });
});

describe("a server that restarts, and a second one during an update", () => {
  it("people decide a round with darts, because nobody knows what the camera missed", () => {
    const { tv, cam, restart } = watching("Ann", "Bob");
    wait(6000);
    cam.sees(31);
    for (const d of [tv, cam]) d.leaves();
    restart();
    tv.comes();
    cam.comes();
    cam.watches();
    expect(tv.bull()).toMatchObject({ measures: false, distances: [null, null] });
    tv.says("starts", 1);
    wait(BULL_MS.read);
    expect(tv.players()).toEqual(["Bob", "Ann"]);
  });

  it("without a dart the camera goes on", () => {
    const { tv, cam, restart } = watching("Ann", "Bob");
    for (const d of [tv, cam]) d.leaves();
    restart();
    cam.comes();
    cam.watches();
    tv.comes();
    expect(tv.bull()).toMatchObject({ measures: true, up: 0 });
  });

  it("somebody who starts gets the 5 seconds again", () => {
    const { join, restart } = setup();
    const phone = join();
    phone.start(match("Ann", "Bob"));
    phone.says("starts", 1);
    wait(4000);
    phone.leaves();
    restart();
    phone.comes();
    wait(BULL_MS.read - 1);
    expect(phone.players()).toBeNull();
    wait(1);
    expect(phone.players()).toEqual(["Bob", "Ann"]);
  });

  it("it waits while nobody is there", () => {
    const { join, store, room } = setup();
    const phone = join();
    phone.start(match("Ann", "Bob"));
    phone.says("starts", 1);
    phone.leaves();
    wait(60_000);
    expect(store.roomGames(room)).toEqual([]);
    phone.comes();
    wait(BULL_MS.read);
    expect(phone.players()).toEqual(["Bob", "Ann"]);
  });

  it.each([
    ["a result", (p: { says: (does: string, player?: number) => unknown }) => p.says("starts", 1)],
    ["a round", () => undefined],
    ["the setup", (p: { says: (does: string) => unknown }) => p.says("setup")],
  ])("after 20 minutes without anybody it is over, also when that server is gone: %s", (_what, first) => {
    const { join, restart, store, room } = setup();
    const phone = join();
    phone.start(match("Ann", "Bob"));
    first(phone);
    const { seq: _, ...before } = phone.state();
    // Somebody is there all the time, so this doesn't count.
    phone.inbox.length = 0;
    if (before.bull?.starts === undefined) wait(BULL_MS.alone);
    phone.leaves();
    wait(BULL_MS.alone - 1);
    phone.comes();
    expect(phone.state()).toMatchObject(before);
    phone.leaves();
    restart();
    wait(BULL_MS.alone);
    phone.comes();
    expect(phone.state()).toMatchObject({ game: null });
    expect(phone.state().bull ?? phone.state().setup).toBeUndefined();
    wait(60_000);
    expect(store.roomGames(room)).toEqual([]);
  });

  it("another server hears that somebody went back to the setup", () => {
    const { join, server } = setup();
    const phone = join();
    phone.start(match("Ann", "Bob"));
    const next = server();
    const other = join("remote", next);
    phone.says("setup");
    expect(other.says("starts", 0)).toMatchObject({ code: "game-moved" });
    expect(other.state()).toMatchObject({ game: null, setup: phone.state().setup });
    // And with which names, when that happens twice.
    phone.start(match("Ann", "Cas"));
    phone.says("setup");
    join("remote", next);
    expect(other.state().setup?.players).toEqual(["Ann", "Cas"]);
  });

  it("the game starts only once, and both servers have the same one", () => {
    const { join, server, store, room } = setup();
    const phone = join();
    phone.start(match("Ann", "Bob"));
    const other = join("remote", server());
    phone.says("starts", 1);
    // It still has the round as it was.
    expect(other.says("starts", 0)).toMatchObject({ code: "game-moved" });
    expect(other.bull().starts).toBe(1);
    const late = { type: "bull", bull: other.bull().id, round: 0, does: "now" };
    wait(BULL_MS.read + 1000);
    expect(store.roomGames(room)).toHaveLength(1);
    expect(other.send(late)).toMatchObject({ code: "game-moved" });
    expect(other.players()).toEqual(["Bob", "Ann"]);
    expect(other.state().game!.id).toBe(phone.state().game!.id);
  });

  it("nobody knows what the camera at the other server saw before that dart", () => {
    const { tv, cam, camera, join, server } = watching("Ann", "Bob");
    const next = server();
    const other = camera("other", next);
    expect(other.bull().measures).toBe(true);
    wait(6000);
    cam.sees(31);
    // Whoever comes in there brings the news.
    const phone = join("remote", next);
    expect(phone.bull()).toMatchObject({ measures: false, distances: [null, null] });
    expect(tv.bull()).toMatchObject({ measures: true, distances: [31, null] });
  });

  it("a camera that comes back hears what was decided at the other server", () => {
    const { tv, cam, join, server } = watching("Ann", "Bob");
    wait(6000);
    cam.sees(31);
    cam.stops("no-board");
    join("remote", server()).says("starts", 1);
    vi.setSystemTime(Date.now() + BULL_MS.away);
    cam.watches();
    expect(tv.bull()).toMatchObject({ starts: 1, distances: [null, null] });
  });

  it("a database that fails for a moment doesn't stop it", () => {
    const failed: unknown[] = [];
    const { join, store } = setup({ onTimerError: (e) => failed.push(e) });
    const phone = join();
    phone.start(match("Ann", "Bob"));
    phone.says("starts", 1);
    const broken = vi.spyOn(store, "endBull").mockImplementation(() => {
      throw new Error("locked");
    });
    wait(BULL_MS.read);
    expect(failed).toHaveLength(1);
    expect(phone.players()).toBeNull();
    broken.mockRestore();
    wait(10_000);
    expect(phone.players()).toEqual(["Bob", "Ann"]);
  });

  it("a dart that couldn't be saved doesn't count twice when it comes again", () => {
    const { tv, cam, store } = watching("Ann", "Bob");
    wait(6000);
    const broken = vi.spyOn(store, "updateBull").mockImplementation(() => {
      throw new Error("locked");
    });
    expect(() => cam.sees(31)).toThrow("locked");
    broken.mockRestore();
    wait(3000);
    cam.sees(31);
    expect(tv.bull()).toMatchObject({ measures: false, distances: [null, null] });
    wait(60_000);
    expect(tv.bull().starts).toBeUndefined();
  });
});

/**
 * Random rounds, with the frames of each camera through the real tracker. A reading is at most 2 mm off to each side. Some
 * darts are missed, a camera can look away for a moment, and sometimes there is a tip that is no dart. Not both in one
 * round: a dart too few and one too many together can give a wrong name, and then people have to say it. The page
 * reports one dart more than belongs in a round, so also with three players and one camera the server hears of it.
 */
describe("in random rounds", () => {
  it.each([
    ["missed darts", 2.5],
    // Before the first dart, between two, and after the last one.
    ["a false tip", 0],
    ["a false tip", 1],
    ["a false tip", 2],
    ["a false tip", 3],
  ] as const)("the cameras never say the wrong player: %s (%s)", (what, when) => {
    const outcomes = { starts: 0, asks: 0, again: 0, waits: 0 };
    const isFalse = what === "a false tip";
    for (let seed = 1; seed <= 200; seed++) {
      let s = seed * 7919;
      const random = () => (s = (s * 48271) % 2147483647) / 2147483647;
      const between = (a: number, b: number) => a + random() * (b - a);
      const { join, camera } = setup();
      const tv = join("scoreboard");
      const phones = new Map(["a", "b"].slice(0, random() < 0.5 ? 1 : 2).map((id) => [id, camera(id)]));
      const names = ["Ann", "Bob", "Cas"].slice(0, random() < 0.5 || when === 3 ? 3 : 2);
      tv.start(match(...names));
      let at = 0;
      const darts: Thrown[] = names.map(() => {
        const [angle, mm] = [between(0, 2 * Math.PI), between(0, 1) ** 2 * 190];
        return { x: mm * Math.cos(angle), y: mm * Math.sin(angle), at: (at += between(4000, 9000)) };
      });
      const reading = (): Reading =>
        !isFalse && random() < 0.15
          ? null
          : { dx: between(-2, 2), dy: between(-2, 2), confidence: between(0.66, 0.95) };
      const end = at + 5000;
      const cameras = [...phones.keys()].map((id): SimulatedCamera => {
        // More than the 2 seconds in which two new ones are too soon after each other.
        const [last, next] = [darts[when - 1]?.at ?? 0, darts[when]?.at ?? at + 4500];
        const from = isFalse ? between(last + 300, next - 300) : between(0, end);
        return {
          ...{ id, frameMs: 100, delayMs: between(50, 400), readings: darts.map(reading) },
          ...(isFalse &&
            id === "a" && {
              falseTips: [{ x: between(-90, 90), y: between(-90, 90), confidence: 0.7, from, to: end }],
            }),
          ...(!isFalse && random() < 0.3 && { blind: [{ from, to: from + between(100, 4000) }] }),
        };
      });
      const events = [
        ...cameras
          .flatMap((c) => reportsOf(c, darts, end, undefined, 4))
          .map(({ camera: id, sighting }) => ({
            at: sighting.at,
            run: () => phones.get(id)!.sees(sighting.x!, sighting.y, { confidence: sighting.confidence! }),
          })),
        ...cameras.flatMap((c) =>
          (c.blind ?? []).flatMap((b) => [
            { at: b.from, run: () => phones.get(c.id)!.stops("no-board") },
            { at: b.to, run: () => phones.get(c.id)!.watches() },
          ]),
        ),
      ].sort((p, q) => p.at - q.at);
      let now = 0;
      for (const e of events) {
        wait(e.at - now);
        now = e.at;
        e.run();
      }
      wait(SETTLE_MS + 1000);
      for (const p of phones.values()) p.stops();
      const { starts, asks, round, throwers, measures } = tv.bull();
      const real = darts.map((d) => Math.hypot(d.x, d.y));
      const closest = real.indexOf(Math.min(...real));
      if (starts !== undefined) expect([seed, starts]).toEqual([seed, closest]);
      // Otherwise they saw that something was wrong, and people have to say it.
      if (round > 0 && measures) expect([seed, throwers.includes(closest)]).toEqual([seed, true]);
      outcomes[starts !== undefined ? "starts" : asks ? "asks" : round > 0 ? "again" : "waits"]++;
      vi.clearAllTimers();
    }
    // Otherwise this says nothing. With a false tip people have to say it, and with two darts at once as well.
    if (isFalse) expect(outcomes.asks).toBeGreaterThan(40);
    else expect(outcomes.starts).toBeGreaterThan(60);
  });
});
