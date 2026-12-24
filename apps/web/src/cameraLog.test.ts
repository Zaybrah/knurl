import type { DetectionResult } from "@knurl/detector-onnx";
import type { ServerMessage } from "@knurl/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { CameraLog, STORE_LIMIT_MS, type Pieces } from "./cameraLog";

afterEach(() => void vi.useRealTimers());

function memory() {
  const kept = new Map<number, string>();
  let next = 1;
  const pieces: Pieces = {
    add: (text) => {
      kept.set(next, text);
      return Promise.resolve(next++);
    },
    list: () => Promise.resolve([...kept].map(([id, text]) => ({ id, size: text.length }))),
    remove: (ids) => {
      ids.forEach((id) => kept.delete(id));
      return Promise.resolve();
    },
    read: () => Promise.resolve([...kept.values()]),
  };
  return { kept, pieces };
}

type Tip = [number, number, string, number];
const tips = (list: Tip[]) =>
  list.map(([boardX, boardY, segment, confidence]) => ({ boardX, boardY, segment, confidence }));
const seen = (...list: Tip[]) =>
  ({
    boardFound: true,
    totalMs: 41.7,
    backend: "wasm",
    darts: tips(list),
    others: [],
  }) as unknown as DetectionResult;

const lines = async (log: CameraLog) =>
  (await (await log.file()).text())
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);

const member = { clientId: "c1", role: "remote" as const };
const state = (cause: object) =>
  ({
    type: "state",
    seq: 12,
    game: {
      id: "g1",
      config: { kind: "x01", players: ["Ann", "Bob"] },
      summary: { turnIndex: 3, currentPlayer: 1 },
      turns: [[{ segment: "T20", x: 1, y: -102 }]],
    },
    cause: { command: cause, by: member },
  }) as unknown as ServerMessage;

it("records nothing until someone starts it, and nothing after they stop", async () => {
  const { kept, pieces } = memory();
  const log = new CameraLog(pieces);
  log.frame(seen([0, -102, "T20", 0.9]), 1920, 1080);
  log.received(state({ type: "undo" }));
  await log.store();
  expect(kept.size).toBe(0);

  log.start({});
  await log.stop();
  log.frame(seen([0, -102, "T20", 0.9]), 1920, 1080);
  expect((await lines(log)).map((l) => l.type)).toEqual(["start", "stop"]);
});

it("records when the cameras saw a fourth dart, and what people corrected after it", async () => {
  const log = new CameraLog(memory().pieces);
  log.start({});
  log.received({ type: "state", seq: 13, game: null, fourthDart: 3 });
  log.received(state({ type: "correct", turn: 3, index: 0, dart: { segment: "S20" } }));
  expect((await lines(log)).slice(1)).toMatchObject([{ fourthDart: 3 }, { cause: { type: "correct", turn: 3 } }]);
  expect((await lines(log))[2]).not.toHaveProperty("fourthDart");
});

it("records frames, what was sent, the answers and the game's state", async () => {
  const log = new CameraLog(memory().pieces, () => 5000);
  log.start({ version: "abc" });
  log.frame(seen([1.234, -102.44, "T20", 0.91234]), 1920, 1080);
  log.frame(seen(), 1920, 1080);
  log.sent({
    type: "throw",
    id: "o1",
    op: "o1",
    source: "knurl-onnx",
    dart: { segment: "T20", x: 1.2, y: -102.4 },
    view: { id: "secret-view", visit: 4, dart: 2, seq: 11 },
    expect: { game: "g1", turn: 3, darts: 1 },
  });
  log.received({ type: "ack", op: "o1", result: "merged" });
  log.received(state({ type: "correct", turn: 3, index: 0, dart: { segment: "S20" } }));
  expect(await lines(log)).toEqual([
    { t: 5000, type: "start", format: 2, version: "abc" },
    { t: 5000, type: "camera", width: 1920, height: 1080, backend: "wasm" },
    { t: 5000, type: "frame", ms: 42, board: true, tips: [[1.2, -102.4, "T20", 0.912]] },
    { t: 5000, type: "frame", ms: 42, board: true, tips: [] },
    {
      t: 5000,
      type: "sent",
      what: "throw",
      op: 1,
      dart: { segment: "T20", x: 1.2, y: -102.4 },
      source: "knurl-onnx",
      visit: 4,
      nth: 2,
      seq: 11,
      turn: 3,
      darts: 1,
    },
    { t: 5000, type: "answer", op: 1, result: "merged" },
    {
      t: 5000,
      type: "state",
      seq: 12,
      game: 1,
      turn: 3,
      player: 1,
      darts: ["T20"],
      cause: { type: "correct", turn: 3, index: 0, dart: { segment: "S20" } },
      by: "remote",
    },
  ]);
});

it("keeps the tips that don't count apart, and says once what runs the model", async () => {
  const log = new CameraLog(memory().pieces, () => 0);
  log.start({});
  const look = {
    ...seen([0, -102, "T20", 0.9]),
    others: tips([[12.34, 50, "S3", 0.12345]]),
  } as unknown as DetectionResult;
  log.frame(look, 1920, 1080);
  log.frame(look, 1920, 1080);
  log.frame({ ...look, backend: "webgpu" }, 1920, 1080);
  const all = await lines(log);
  expect(all.filter((l) => l.type === "camera").map((l) => l.backend)).toEqual(["wasm", "webgpu"]);
  expect(all[2]).toMatchObject({ tips: [[0, -102, "T20", 0.9]], others: [[12.3, 50, "S3", 0.123]] });
});

it("numbers games and this phone's commands, and starts again with each recording", async () => {
  const log = new CameraLog(memory().pieces, () => 0);
  const send = (op: string) =>
    log.sent({ type: "takeout", id: op, op, expect: { game: "g1", turn: 0, darts: 1, after: "before" } });
  const game = (id: string, op?: string) => {
    const m = state({ type: "takeout", op, expect: { game: id, turn: 0, darts: 1, after: "before" } });
    if (m.type === "state") m.game!.id = id;
    log.received(m);
  };
  log.start({});
  send("a");
  send("b");
  send("a");
  game("g1", "b");
  game("g2", "from another phone");
  game("g1");
  log.received({ type: "error", code: "game-moved", message: "Too late for Ann", id: "b" });
  await log.stop();
  log.start({});
  game("g2");
  send("b");
  const all = await lines(log);
  expect(all.map((l) => [l.type, l.op, l.game, (l.cause as { op?: number } | undefined)?.op])).toEqual([
    ["start", undefined, undefined, undefined],
    ["sent", 1, undefined, undefined],
    ["sent", 2, undefined, undefined],
    ["sent", 1, undefined, undefined],
    ["state", undefined, 1, 2],
    ["state", undefined, 2, undefined],
    ["state", undefined, 1, undefined],
    ["refused", 2, undefined, undefined],
    ["stop", undefined, undefined, undefined],
    ["start", undefined, undefined, undefined],
    ["state", undefined, 1, undefined],
    ["sent", 1, undefined, undefined],
  ]);
  expect(all[4]!.cause).toEqual({ type: "takeout", op: 2, expect: { turn: 0, darts: 1 } });
});

it("writes only what it knows of each command, whatever else is in it", async () => {
  const log = new CameraLog(memory().pieces);
  log.start({});
  const secret = {
    id: "SECRET",
    op: "SECRET",
    name: "SECRET",
    expect: { game: "SECRET", turn: 1, darts: 0, after: "SECRET" },
  };
  const dart = { segment: "S5", x: 1, y: 2, confidence: 0.5, by: "SECRET" };
  const view = { id: "SECRET", visit: 1 };
  for (const command of [
    { type: "throw", dart, source: "SECRET", view, ...secret },
    { type: "visit", visit: { total: 60, darts: 3, by: "SECRET" }, ...secret },
    { type: "takeout", view, ...secret },
    { type: "correct", turn: 1, index: 0, dart, ...secret },
    { type: "undo", ...secret },
    { type: "game.abandon", ...secret },
    { type: "game.start", config: { kind: "x01", players: ["SECRET"] }, ...secret },
    { type: "from a later version", ...secret },
  ]) {
    const m = state(command);
    log.received({ ...m, applied: ["SECRET"] } as ServerMessage);
    if (command.type === "throw" || command.type === "takeout") log.sent(command as never);
  }
  log.received({ type: "welcome", protocol: 4, room: "SECRET", clientId: "SECRET", role: "camera" });
  log.received({ type: "members", members: [{ clientId: "SECRET", role: "remote", name: "SECRET" }] });
  log.received({ type: "error", code: "bad-message", message: "SECRET", id: "SECRET" });
  expect(await (await log.file()).text()).not.toContain("SECRET");
  const all = await lines(log);
  expect(all[1]!.cause).toEqual({
    type: "throw",
    dart: { segment: "S5", x: 1, y: 2, confidence: 0.5 },
    source: "other",
    expect: { turn: 1, darts: 0 },
  });
});

it("keeps names and the camera's secret id out of the file", async () => {
  const log = new CameraLog(memory().pieces);
  log.start({});
  log.received(state({ type: "game.start", config: { kind: "x01", players: ["Ann", "Bob"] } }));
  const expected = { game: "g1", turn: 3, darts: 1 };
  log.sent({ type: "takeout", id: "o2", op: "o2", view: { id: "secret-view", visit: 0 }, expect: expected });
  const text = await (await log.file()).text();
  expect(text).toContain('"game.start"');
  expect(text).not.toMatch(/Ann|Bob|secret-view/);
});

it("stores every few seconds, and goes on after a reload", async () => {
  const { kept, pieces } = memory();
  let now = 0;
  const first = new CameraLog(pieces, () => now);
  first.start({});
  for (; now < 12_000; now += 100) first.frame(seen(), 640, 480);
  await Promise.resolve();
  // Not stopped or saved: the page is gone.
  await new Promise((r) => setTimeout(r));
  const before = [...kept.values()].join("").split("\n").length;
  expect(before).toBeGreaterThan(95);
  const second = new CameraLog(pieces, () => now);
  second.start({});
  const all = await lines(second);
  expect(all.length).toBe(before);
  expect(all.at(-1)).toMatchObject({ type: "start" });
  expect(second.current().size).toBe([...kept.values()].join("").length);
});

it("drops the oldest part at the size limit", async () => {
  const { pieces } = memory();
  let now = 0;
  const log = new CameraLog(pieces, () => now, 200_000);
  log.start({});
  for (; now < 60_000; now += 100) log.frame(seen([1, 2, "S1", 0.5]), 640, 480);
  await log.store();
  expect(log.current().full).toBe(false);
  for (; now < 600_000; now += 100) log.frame(seen([1, 2, "S1", 0.5]), 640, 480);
  const all = await lines(log);
  expect(log.current().size).toBeLessThanOrEqual(200_000);
  expect(log.current().full).toBe(true);
  // Also known after a reload.
  const next = new CameraLog(pieces, () => now, 200_000);
  await next.store();
  expect(next.current()).toMatchObject({ full: true, recording: false });
  expect(log.current().size).toBeGreaterThan(190_000);
  expect(all.at(-1)!.t).toBe(599_900);
  expect(all[0]!.t).toBeGreaterThan(100_000);
  await log.clear();
  expect(log.current()).toMatchObject({ size: 0, full: false });
  expect(await lines(log)).toEqual([]);
});

it("stops and says so when the phone can't store it", async () => {
  const { pieces } = memory();
  const log = new CameraLog({ ...pieces, add: () => Promise.reject(new Error("full")) });
  log.start({});
  await log.store();
  expect(log.current()).toMatchObject({ recording: false, problem: expect.stringContaining("can't store") as string });
});

/** A storage that answers nothing until `answer` is called. */
function stuck() {
  const { kept, pieces } = memory();
  let answer!: () => void;
  const wait = new Promise<void>((resolve) => (answer = resolve));
  const add: Pieces["add"] = (text) => wait.then(() => pieces.add(text));
  return { kept, answer, pieces: { ...pieces, add } };
}

it("says so when the storage doesn't answer, keeps no more in memory, and goes on when it does", async () => {
  vi.useFakeTimers();
  const { kept, answer, pieces } = stuck();
  const log = new CameraLog(pieces);
  log.start({ version: "abc" });
  const frames = async (ms: number) => {
    for (let i = 0; i < ms; i += 100) {
      log.frame(seen(), 640, 480);
      await vi.advanceTimersByTimeAsync(100);
    }
  };
  // The first part goes to the storage after 5 seconds.
  await frames(5000 + STORE_LIMIT_MS - 100);
  expect(log.current()).toMatchObject({ recording: true, problem: null });
  await frames(300);
  expect(log.current()).toMatchObject({ recording: false, problem: expect.stringContaining("respond") as string });
  await frames(600_000);
  expect(kept.size).toBe(0);
  answer();
  await vi.advanceTimersByTimeAsync(0);
  expect(log.current()).toMatchObject({ recording: true, problem: null });
  await frames(1000);
  const all = await lines(log);
  // The 15 seconds before it stopped, nothing of the 10 minutes after, and a new start.
  expect(all.filter((l) => l.type === "frame").length).toBeGreaterThanOrEqual(160);
  expect(all.filter((l) => l.type === "frame").length).toBeLessThanOrEqual(165);
  expect(all.filter((l) => l.type === "start")).toMatchObject([{ version: "abc" }, { version: "abc" }]);
});

it("doesn't start again by itself when someone had stopped it", async () => {
  vi.useFakeTimers();
  const { answer, pieces } = stuck();
  const log = new CameraLog(pieces);
  log.start({});
  void log.stop();
  await vi.advanceTimersByTimeAsync(STORE_LIMIT_MS);
  expect(log.current().problem).toContain("respond");
  expect(log.current().problem).not.toContain("goes on by itself");
  answer();
  await vi.advanceTimersByTimeAsync(0);
  expect(log.current()).toMatchObject({ recording: false, problem: null });
});

it("doesn't start again when someone deletes the log while the storage doesn't answer", async () => {
  vi.useFakeTimers();
  const { kept, answer, pieces } = stuck();
  const log = new CameraLog(pieces);
  log.start({});
  void log.store();
  log.frame(seen(), 640, 480);
  await vi.advanceTimersByTimeAsync(STORE_LIMIT_MS);
  expect(log.current().problem).toContain("goes on by itself");
  const deleted = log.clear().catch(() => "too late");
  expect(log.current().problem).not.toContain("goes on by itself");
  // Also when the page has already said that it couldn't be deleted.
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await deleted).toBe("too late");
  answer();
  await vi.advanceTimersByTimeAsync(0);
  expect(log.current()).toMatchObject({ recording: false, problem: null, size: 0 });
  log.frame(seen(), 640, 480);
  await log.store();
  expect(kept.size).toBe(0);
  // Until someone starts it.
  log.start({});
  expect((await lines(log)).map((l) => l.type)).toEqual(["start"]);
});

it("says so again when someone starts it while the storage still doesn't answer", async () => {
  vi.useFakeTimers();
  const { answer, pieces } = stuck();
  const log = new CameraLog(pieces);
  log.start({});
  void log.store();
  await vi.advanceTimersByTimeAsync(STORE_LIMIT_MS);
  log.start({});
  expect(log.current()).toMatchObject({ recording: true, problem: null });
  void log.store();
  await vi.advanceTimersByTimeAsync(STORE_LIMIT_MS);
  expect(log.current()).toMatchObject({ recording: false });
  answer();
  await vi.advanceTimersByTimeAsync(0);
  expect(log.current()).toMatchObject({ recording: true, problem: null });
});

it("doesn't wait for ever to save or delete", async () => {
  vi.useFakeTimers();
  const log = new CameraLog(stuck().pieces);
  log.start({});
  const saved = expect(log.file()).rejects.toThrow("respond");
  const deleted = expect(log.clear()).rejects.toThrow("respond");
  await vi.advanceTimersByTimeAsync(30_000);
  await saved;
  await deleted;
});

it("records why a turn ended by itself or stayed", async () => {
  const log = new CameraLog(memory().pieces, () => 0);
  log.saw({ type: "takeout" }, true);
  log.start({});
  log.saw({ type: "dart", dart: { segment: "S20", x: 1, y: -102, confidence: 0.36 } }, true);
  log.saw({ type: "unsure", unsure: true }, true);
  log.saw({ type: "status", status: "no-board" }, true);
  log.saw({ type: "unsure", unsure: false }, true);
  log.saw({ type: "letGo", x: 1.23, y: -103, left: 1 }, true);
  log.saw({ type: "takeout", covered: true }, true);
  log.saw({ type: "takeout" }, false);
  expect((await lines(log)).slice(1)).toEqual([
    { t: 0, type: "saw", what: "dart", segment: "S20", confidence: 0.36, counts: true },
    { t: 0, type: "saw", what: "unsure", unsure: true, counts: true },
    { t: 0, type: "saw", what: "unsure", unsure: false, counts: true },
    { t: 0, type: "saw", what: "letGo", x: 1.2, y: -103, left: 1, counts: true },
    { t: 0, type: "saw", what: "takeout", covered: true, counts: true },
    { t: 0, type: "saw", what: "takeout", counts: false },
  ]);
});
