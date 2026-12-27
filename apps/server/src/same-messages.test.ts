/**
 * Random evenings in a room for one home, and every message that every device gets in them. For a change that may not be
 * noticed there: run it on the version before (copy this file to it) and on the new one, and compare the two files.
 *
 *   MESSAGES=before.txt EVENINGS=5000 pnpm --filter @knurl/server exec vitest run same-messages
 *
 * Each line has the number of an evening and a hash of its messages. SHOW=<number> writes the messages of that one instead.
 * The normal test run plays a few, and checks that they are the same twice.
 */
import { PROTOCOL_VERSION, type ClientMessageInput, type ServerMessage } from "@knurl/protocol";
import { ALL_SEGMENTS, dartsIn, segmentAt, type Segment } from "@knurl/rules";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Hub } from "./hub";
import { Store } from "./store";

type Role = "scoreboard" | "remote" | "camera";
type Config = Extract<ClientMessageInput, { type: "game.start" }>["config"];
type State = Extract<ServerMessage, { type: "state" }>;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const START = 1_700_000_000_000;

function randomOf(seed: number) {
  let a = (seed * 0x9e3779b1) | 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    below: (n: number) => Math.floor(next() * n),
    pick: <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)]!,
  };
}
type Random = ReturnType<typeof randomOf>;

function configOf(r: Random): Config {
  const people = ["Ann", "Bob", "Cees"].slice(0, 1 + r.below(3));
  const legs = 1 + r.below(3);
  const computer =
    people.length > 1 && r.chance(0.3) ? { computer: { player: r.below(people.length), average: 40 } } : {};
  const kind = r.below(6);
  if (kind < 3)
    return { kind: "x01", players: people, startScore: r.pick([41, 101, 301]), outMode: "double", legs, ...computer };
  if (kind === 3) return { kind: "cricket", players: people, legs };
  if (kind === 4) return { kind: "clock", players: people, legs };
  return { kind: "bobs27", players: people };
}

/** Everything that the devices got, in order. */
function evening(seed: number): string[] {
  vi.setSystemTime(START);
  const r = randomOf(seed);
  const heard: string[] = [];
  const store = new Store(":memory:", Date.now);
  let [clients, games, ops, devices] = [0, 0, 0, 0];
  const ids = { client: () => `c${clients++}`, game: () => `g${games++}` };
  const newHub = () => new Hub(store, { ids, video: true, burst: 1e9, now: Date.now });
  let hub = newHub();
  store.createRoom("ROOM23");

  const device = (role: Role) => {
    const name = `${role}${devices++}`;
    let last: State | null = null;
    let me = "";
    let session: ReturnType<Hub["open"]> | null = null;
    /** What it saw while it was away. */
    const waiting: string[] = [];
    const view = { id: `${name}-1`, visit: 1, dart: 0 };
    const join = () => {
      session = hub.open({
        send: (m) => {
          const message = m as ServerMessage;
          heard.push(`${name} ${JSON.stringify(message)}`);
          if (message.type === "state") last = message;
          if (message.type === "welcome") me = message.clientId;
        },
        close: (code) => void heard.push(`${name} closed ${code}`),
      });
      session.message(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room: "ROOM23", role }));
      for (const m of waiting.splice(0)) session.message(m);
    };
    const send = (m: object) => {
      if (session) session.message(JSON.stringify(m));
      else if ("op" in m) waiting.push(JSON.stringify(m));
    };
    const expected = () => {
      const game = last?.game;
      return game && { game: game.id, turn: game.summary.turnIndex, darts: dartsIn(game.turns.at(-1)!) };
    };
    const queued = (m: object) => {
      const expect = expected();
      const op = `o${ops++}`;
      send(expect && r.chance(0.9) ? { ...m, id: op, op, expect } : m);
    };
    join();
    return {
      ...{ role, view, send, queued, expected },
      me: () => me,
      game: () => last?.game ?? null,
      seq: () => last?.seq ?? 0,
      isHere: () => session !== null,
      leave: () => {
        session?.close();
        session = null;
      },
      join,
    };
  };
  type Device = ReturnType<typeof device>;

  const tv = device("scoreboard");
  const remotes = Array.from({ length: 1 + r.below(2) }, () => device("remote"));
  const cameras = Array.from({ length: r.below(3) }, () => device("camera"));
  const all = [tv, ...remotes, ...cameras];
  /** What is in the board. */
  let board: { x: number; y: number }[] = [];
  /** What cameras saw, and send a moment later: people can do something in between. */
  const late: (() => void)[] = [];

  /** As it was when the camera saw it, also when it arrives later. */
  const report = (c: Device, m: object) => {
    const expect = c.expected();
    const op = `o${ops++}`;
    const send = () => c.send({ ...m, ...(expect && { id: op, op, expect }) });
    if (r.chance(0.35)) late.push(send);
    else send();
  };
  const saw = (c: Device, at: { x: number; y: number }) => {
    const dart = { x: at.x + r.below(5) - 2, y: at.y + r.below(5) - 2 };
    report(c, {
      ...{ type: "throw", source: "knurl-onnx" },
      dart: { ...dart, segment: segmentAt(dart.x, dart.y), confidence: 0.8 },
      view: { ...c.view, dart: ++c.view.dart, seq: c.seq() },
    });
  };
  const sawOut = (c: Device) => {
    report(c, { type: "takeout", view: { id: c.view.id, visit: c.view.visit, seq: c.seq() } });
    c.view.visit++;
    c.view.dart = 0;
  };
  const segment = (): Segment => (r.chance(0.6) ? r.pick(["S20", "T20", "S5", "D20", "S1"]) : r.pick(ALL_SEGMENTS));

  tv.send({ type: "game.start", config: configOf(r) });
  for (let step = 0; step < 90; step++) {
    const remote = r.pick([...remotes, tv]);
    const game = remote.game();
    if ((!game || game.summary.finished) && r.chance(0.5)) remote.send({ type: "game.start", config: configOf(r) });
    const what = r.below(100);
    const arrives = r.chance(0.7) ? late.splice(0) : [];
    if (what < 30 && cameras.length > 0) {
      const at = { x: r.below(300) - 150, y: r.below(300) - 150 };
      board.push(at);
      for (const c of cameras) {
        if (r.chance(0.9)) saw(c, at);
        // One that thought the board was empty sees a dart again.
        if (r.chance(0.1)) saw(c, r.pick(board));
      }
    } else if (what < 45) remote.queued({ type: "throw", dart: { segment: segment() } });
    else if (what < 60) {
      // Not always all of them: a camera can be wrong, or somebody presses too early.
      if (r.chance(0.7)) board = [];
      if (cameras.length === 0 || r.chance(0.3)) remote.queued({ type: "takeout" });
      for (const c of cameras) if (r.chance(0.9)) sawOut(c);
    } else if (what < 63) remote.queued({ type: "visit", visit: { total: r.pick([26, 60, 100]), darts: 3 } });
    else if (what < 70 && game) {
      const turn = Math.max(0, game.summary.turnIndex - r.below(3));
      const at = { turn, index: r.below(3), ...(r.chance(0.3) && { takesNone: true }) };
      remote.send(r.chance(0.7) ? { type: "correct", ...at, dart: { segment: segment() } } : { type: "remove", ...at });
    } else if (what < 76) remote.send({ type: "undo", ...(r.chance(0.7) && game && { seen: remote.expected() }) });
    else if (what < 84 && cameras.length > 0) {
      const c = r.pick(cameras);
      const some = (name: string) => r.chance(0.2) && { [name]: true };
      const turn = c.game()?.summary.turnIndex ?? 0;
      c.send({
        ...{ type: "camera.status", status: r.pick(["watching", "watching", "watching", "no-board", "off"]) },
        ...{ view: c.view.id, seq: c.seq(), ...some("doubtsDartsOut"), ...some("asksDartsOut"), ...some("video") },
        ...{ ...some("pictures"), ...some("doubtsTwenty"), ...(r.chance(0.1) && { missesDart: turn }) },
      });
    } else if (what < 87 && cameras.length > 0) {
      const c = r.pick(cameras);
      if (r.chance(0.6)) c.send({ type: "camera.status", status: "watching", view: c.view.id, video: true });
      if (r.chance(0.7))
        c.send({ type: "video.signal", to: tv.me(), data: { kind: "stops", call: "a1", reason: "slow" } });
      else tv.send({ type: "video.signal", to: c.me(), data: { kind: "shows", call: "a1", on: true } });
    } else if (what < 91) {
      const d = r.pick(all);
      if (d.isHere()) d.leave();
      else d.join();
    } else if (what < 92) {
      // The server starts again, or an update: then some stay at the old one for a while.
      const isUpdate = r.chance(0.5);
      const here = all.filter((d) => d.isHere() && !(isUpdate && r.chance(0.5)));
      hub = newHub();
      for (const d of here) {
        d.leave();
        d.join();
      }
    } else if (what < 93) remote.send({ type: "game.start", config: configOf(r) });
    else if (what < 94) remote.send({ type: "game.abandon" });
    else for (const d of all) d.send({ type: "ping" });
    for (const send of arrives) send();
    for (const c of cameras)
      if (r.chance(0.6)) c.send({ type: "camera.status", status: "watching", view: c.view.id, seq: c.seq() });
    vi.advanceTimersByTime(r.pick([0, 50, 300, 700, 1300, 1700, 2600, 4700, 9000]));
  }
  vi.clearAllTimers();
  store.close();
  return heard;
}

const hash = (lines: readonly string[]) => createHash("sha256").update(lines.join("\n")).digest("hex");
const { MESSAGES, EVENINGS = "1000", SHOW } = process.env;

it("has evenings in which everything happens, the same each time", { timeout: 20_000 }, () => {
  const lines = Array.from({ length: 80 }, (_, i) => evening(i + 1));
  for (let i = 0; i < 10; i++) expect(hash(evening(i + 1))).toBe(hash(lines[i]!));
  const text = lines.flat().join("\n");
  for (const part of [
    ...['"late"', '"merged"', '"game-moved"', '"turn-closed"', '"no-such-dart"', '"finished":true', '"total":'],
    ...['"fourthDart"', '"dartsOut"', '"video":true', '"video.signal"', '"legWinner":0', '"computer"', '"noDart"'],
    ...['"doubtsTwenty":true', '"missesDart"', '"type":"undo"', '"waitsForDarts"'],
  ])
    expect(text, part).toContain(part);
});

it.runIf(MESSAGES)("writes a hash of each evening", { timeout: 3_600_000 }, () => {
  if (SHOW) return writeFileSync(MESSAGES!, evening(Number(SHOW)).join("\n"));
  writeFileSync(
    MESSAGES!,
    Array.from({ length: Number(EVENINGS) }, (_, i) => `${i + 1} ${hash(evening(i + 1))}`).join("\n"),
  );
});
