import type { DetectionResult } from "@knurl/detector-onnx";
import type { ServerMessage } from "@knurl/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { cleanLog } from "@knurl/protocol/training-log";
import { bothLogs, CameraLog, STORE_LIMIT_MS, type Pieces } from "./cameraLog";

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
/** The top, the bottom, the left and the right of the board. */
const BOARD = [
  [900, 140],
  [1020, 940],
  [560, 600],
  [1360, 480],
].map(([x, y]) => ({ x: x!, y: y!, confidence: 0.9 }));
const seen = (...list: Tip[]) =>
  ({
    boardFound: true,
    calibration: BOARD,
    totalMs: 41.7,
    backend: "wasm",
    darts: tips(list),
    others: [],
  }) as unknown as DetectionResult;

/** Every line in it. The server keeps only what it knows of a log, so each field that is written has to be in its list. */
const lines = async (log: CameraLog) => {
  const parsed = (text: string) =>
    text
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  const text = await (await log.file()).text();
  if (text) expect(parsed(cleanLog(text)!.text)).toEqual(parsed(text));
  return parsed(text);
};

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

it("says when it is the computer's turn, because its darts were never in the board", async () => {
  const log = new CameraLog(memory().pieces);
  log.start({});
  const m = state({ type: "undo" }) as Extract<ServerMessage, { type: "state" }>;
  const game = (player: number) => ({
    ...m.game!,
    config: { ...m.game!.config, computer: { player, average: 40 } },
  });
  log.received(m);
  // It isn't up.
  log.received({ ...m, game: game(0) });
  log.received({ ...m, game: game(1), cause: undefined });
  // Its last dart can win the match.
  log.received({ ...m, game: { ...game(1), summary: { ...m.game!.summary, finished: true } } });
  log.received({ ...m, game: null });
  expect((await lines(log)).slice(1).map((l) => l.computer)).toEqual([undefined, undefined, true, true, undefined]);
});

it("leaves out the darts of the other home, and what people do there", async () => {
  const log = new CameraLog(memory().pieces);
  // It hears where it is before it records.
  log.received({ type: "welcome", protocol: 4, room: "MATCH", clientId: "c9", role: "camera", board: 1 });
  log.start({});
  const m = state({ type: "correct", turn: 2, index: 0, dart: { segment: "S20" } }) as Extract<
    ServerMessage,
    { type: "state" }
  >;
  /** Ann throws at board 1 and Bob at board 2. */
  const at = (player: number, by: number) => ({
    ...m,
    game: {
      ...m.game!,
      config: { ...m.game!.config, boards: [1, 2] },
      summary: { ...m.game!.summary, currentPlayer: player },
    },
    cause: { ...m.cause!, by: { ...m.cause!.by, board: by } },
  });
  for (const [player, by] of [
    [0, 1],
    [1, 2],
    [1, 1],
    [0, 2],
  ] as const)
    log.received(at(player, by));
  const [, own, theirs, herFix, begins] = await lines(log);
  expect(own).toMatchObject({ darts: ["T20"], cause: { type: "correct" }, by: "remote" });
  expect(own).not.toHaveProperty("elsewhere");
  expect(theirs).toMatchObject({ player: 1, elsewhere: true });
  for (const field of ["darts", "cause", "by", "noDart"]) expect(theirs).not.toHaveProperty(field);
  // Her home fixes a dart of its own while Bob is up.
  expect(herFix).toMatchObject({ elsewhere: true, cause: { type: "correct" }, by: "remote" });
  expect(herFix).not.toHaveProperty("darts");
  // What Bob's home did last is the reason that her turn begins.
  expect(begins).toMatchObject({ darts: ["T20"] });
  for (const field of ["cause", "by", "elsewhere"]) expect(begins).not.toHaveProperty(field);
});

it("records frames, what was sent, the answers and the game's state", async () => {
  const log = new CameraLog(memory().pieces, () => 5000);
  log.start({ version: "1a2b3c4" });
  log.frame(seen([1.234, -102.44, "T20", 0.91234]), 1920, 1080);
  log.frame({ ...seen(), times: { copy: 11.6, picture: 20.2, network: 20.4, points: 0.3 } }, 1920, 1080);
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
    { t: 5000, type: "start", format: 2, version: "1a2b3c4" },
    { t: 5000, type: "camera", width: 1920, height: 1080, backend: "wasm" },
    {
      t: 5000,
      type: "board",
      points: [
        [900, 140],
        [1020, 940],
        [560, 600],
        [1360, 480],
      ],
    },
    { t: 5000, type: "frame", ms: 42, board: true, tips: [[1.2, -102.4, "T20", 0.912]] },
    { t: 5000, type: "frame", ms: 42, parts: [12, 20, 20, 0], board: true, tips: [] },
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
  // Also when it was loaded anew.
  const sizes = () => ({ now: null, most: null });
  for (let i = 0; i < 2; i++) log.frame({ ...look, backend: "webgpu" }, 1920, 1080, sizes, true);
  const cameras = (await lines(log)).filter((l) => l.type === "camera");
  expect(cameras.map((l) => l.anew)).toEqual([undefined, undefined, true]);
  // And when the browser hears from the chip in another way.
  const runs = { build: "jspi" } as const;
  log.frame({ ...look, backend: "webgpu" }, 1920, 1080, sizes, true, runs);
  for (let i = 0; i < 2; i++)
    log.frame({ ...look, backend: "webgpu" }, 1920, 1080, sizes, true, { ...runs, chip: "helped" });
  expect((await lines(log)).flatMap((l) => (l.type === "camera" ? [l.chip] : []))).toEqual([
    ...[undefined, undefined, undefined, undefined, "helped"],
  ]);
  expect(all[3]).toMatchObject({ tips: [[0, -102, "T20", 0.9]], others: [[12.3, 50, "S3", 0.123]] });
});

it("says where the board is in the picture, and again only when that changes", async () => {
  const log = new CameraLog(memory().pieces, () => 0);
  const look = (dx: number, more: object = {}, width = 1920, height = 1080) =>
    log.frame({ ...seen(), calibration: BOARD.map((p) => ({ ...p, x: p.x + dx })), ...more }, width, height);
  const places = async () =>
    (await lines(log)).filter((l) => l.type === "board").map((l) => (l.points as number[][])[0]![0]);
  log.start({});
  // Without a board in view its points mean nothing.
  look(300, { boardFound: false, calibration: BOARD });
  expect(await places()).toEqual([]);
  for (const dx of [0, 0.6, -0.7, 9, 0]) look(dx);
  expect(await places()).toEqual([900]);
  // Someone bumps the phone, and later it sinks slowly.
  look(12);
  look(12.4);
  for (let dx = 12; dx <= 36; dx++) look(dx);
  expect(await places()).toEqual([900, 912, 923, 934]);
  // Only one of the four is enough.
  look(36, { calibration: BOARD.map((p, i) => ({ ...p, x: p.x + 36, y: p.y + (i === 3 ? 20 : 0) })) });
  expect(await places()).toHaveLength(5);
  look(36);
  expect(await places()).toHaveLength(6);
  // The same points in another size of the picture, and in another recording.
  look(36);
  look(36, {}, 1280, 720);
  expect((await places()).slice(6)).toEqual([936]);
  await log.stop();
  log.start({});
  look(36, {}, 1280, 720);
  expect((await places()).slice(7)).toEqual([936]);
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

it("says how large the camera's picture is and can be, as far as the browser says so", async () => {
  const log = new CameraLog(memory().pieces);
  log.start({});
  let asked = 0;
  const sizes = () => {
    asked++;
    return { now: { width: 1920, height: 1080, fps: 30 }, most: { width: 4032, height: 3024 } };
  };
  log.frame(seen(), 1920, 1080, sizes);
  log.frame(seen(), 1920, 1080, sizes);
  expect(asked).toBe(1);
  log.frame(seen(), 1280, 720);
  const [first, second] = (await lines(log)).filter((l) => l.type === "camera");
  expect(first).toMatchObject({ width: 1920, height: 1080, fps: 30, maxWidth: 4032, maxHeight: 3024 });
  expect(first).not.toHaveProperty("maxFps");
  expect(Object.keys(second!).sort()).toEqual(["backend", "height", "t", "type", "width"]);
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

it("still says where the board is after the oldest part is gone, also when the phone never moved", async () => {
  let now = 0;
  const log = new CameraLog(memory().pieces, () => now, 200_000);
  log.start({});
  for (; now < 600_000; now += 100) log.frame(seen([1, 2, "S1", 0.5]), 640, 480);
  const all = await lines(log);
  expect(all[0]!.type).not.toBe("start");
  const text = (l: object) => JSON.stringify(l).length + 1;
  const before = (type: string) =>
    all
      .slice(
        0,
        all.findIndex((l) => l.type === type),
      )
      .reduce((sum, l) => sum + text(l), 0);
  for (const type of ["camera", "board"]) {
    expect(all.some((l) => l.type === type)).toBe(true);
    expect(before(type)).toBeLessThan(33_000);
    // Not more often than that: it is less than 1% of the log.
    expect(all.filter((l) => l.type === type).length).toBeLessThanOrEqual(7);
  }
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
  log.start({ version: "1a2b3c4" });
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
  expect(all.filter((l) => l.type === "start")).toMatchObject([{ version: "1a2b3c4" }, { version: "1a2b3c4" }]);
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
  log.saw({ type: "unsure", unsure: true, goneFor: 2300 }, true);
  log.saw({ type: "status", status: "no-board" }, true);
  log.saw({ type: "unsure", unsure: false }, true);
  log.saw({ type: "takeout", covered: true }, true);
  log.saw({ type: "takeout" }, false);
  log.saw({ type: "aside", aside: true }, true);
  expect((await lines(log)).slice(1)).toEqual([
    { t: 0, type: "saw", what: "dart", segment: "S20", confidence: 0.36, counts: true },
    { t: 0, type: "saw", what: "unsure", unsure: true, goneFor: 2300, counts: true },
    { t: 0, type: "saw", what: "unsure", unsure: false, counts: true },
    { t: 0, type: "saw", what: "takeout", covered: true, counts: true },
    { t: 0, type: "saw", what: "takeout", counts: false },
    { t: 0, type: "saw", what: "aside", aside: true, counts: true },
  ]);
});

it("records whether the camera was sure where the 20 is, and that a person said so", async () => {
  const log = new CameraLog(memory().pieces, () => 5000);
  log.start({});
  log.twenty({ slant: 1.234, turned: [1.26, null], sure: [], agrees: false, counts: false });
  log.twenty({ slant: 1.234, said: "20" });
  log.twenty({ slant: 1.234, said: "another" });
  log.twenty({ slant: 1.234, said: "again" });
  log.twenty({ slant: 1.234, mm: 4.25 });
  log.twenty({ slant: 1.234, mm: 30.04, sagged: true });
  log.twenty({ slant: 1.234, turned: [1.26], sure: [], agrees: true, counts: true, beside: true, mm: 10.44 });
  log.twenty({ slant: 1.234, none: "slow" });
  log.twenty({
    ...{ slant: 1.234, turned: [40.04], sure: [0.876], agrees: false, why: "another", counts: false },
    ...{ ms: 812, loadMs: 2100, on: "wasm" },
  });
  expect((await lines(log)).slice(1)).toEqual([
    { t: 5000, type: "twenty", what: "check", slant: 1.2, turned: [1.3, null], agrees: false, counts: false },
    { t: 5000, type: "twenty", what: "said", slant: 1.2 },
    { t: 5000, type: "twenty", what: "another", slant: 1.2 },
    { t: 5000, type: "twenty", what: "again", slant: 1.2 },
    { t: 5000, type: "twenty", what: "follows", slant: 1.2, mm: 4.3 },
    { t: 5000, type: "twenty", what: "sagged", slant: 1.2, mm: 30 },
    {
      t: 5000,
      type: "twenty",
      what: "check",
      slant: 1.2,
      turned: [1.3],
      agrees: true,
      counts: true,
      beside: true,
      mm: 10.4,
    },
    { t: 5000, type: "twenty", what: "none", slant: 1.2, why: "slow" },
    {
      ...{ t: 5000, type: "twenty", what: "check", slant: 1.2, turned: [40], sure: [0.88], agrees: false },
      ...{ why: "another", counts: false, ms: 812, loadMs: 2100, on: "wasm" },
    },
  ]);
});

it("begins with the last check of the 20 and what was said after it, also in the next log", async () => {
  let now = 1000;
  const log = new CameraLog(memory().pieces, () => now);
  const check = (agrees: boolean) => log.twenty({ slant: 1, turned: [1], sure: [], agrees, counts: agrees });
  check(true);
  now = 2000;
  check(false);
  log.twenty({ slant: 1, said: "another" });
  now = 2500;
  log.twenty({ slant: 1, said: "20" });
  // That it moves along with the board says nothing about who was sure.
  log.twenty({ slant: 1, mm: 2.1 });
  now = 6000;
  log.start({});
  const twenties = async () =>
    (await lines(log)).filter((l) => l.type === "twenty").map(({ what, ago, agrees }) => [what, ago, agrees]);
  const before = [
    ["check", 4000, false],
    ["another", 4000, undefined],
    ["said", 3500, undefined],
  ];
  expect(await twenties()).toEqual(before);
  // During the log, and then once more at the start of the next one.
  check(true);
  await log.stop();
  now = 8000;
  log.start({});
  expect(await twenties()).toEqual([...before, ["check", undefined, true], ["check", 2000, true]]);
});

it("records which tip didn't count, because of which one, and that it counts after all", async () => {
  const log = new CameraLog(memory().pieces, () => 5000);
  const dart = { segment: "S1", x: 18.04, y: -128, confidence: 0.40049 };
  log.leftOut({ dart });
  log.start({});
  log.leftOut({ dart, instead: { segment: "S20", x: 0.26, y: -120, confidence: 0.7 } });
  log.leftOut({ dart });
  const logged = { segment: "S1", x: 18, y: -128, confidence: 0.4 };
  expect((await lines(log)).slice(1)).toEqual([
    {
      ...{ t: 5000, type: "left-out", dart: logged },
      instead: { segment: "S20", x: 0.3, y: -120, confidence: 0.7 },
    },
    { t: 5000, type: "left-out", dart: logged },
  ]);
});

it("records where the phone is before the look that says so, once for each place, and again after the camera", async () => {
  const log = new CameraLog(memory().pieces, () => 5000);
  const at = { x: 720, y: 360, z: 940 };
  const look = (phone?: typeof at | null, width = 1920) =>
    log.frame(seen([0, -102, "T20", 0.9]), width, 1080, undefined, false, undefined, phone);
  look(at);
  log.start({ inLine: true });
  // A look without the board says nothing about it.
  look();
  look(null);
  look(null);
  look(at);
  look(at);
  look();
  look(at);
  look({ ...at, x: 400 });
  look({ ...at, x: 400 }, 1280);
  const all = await lines(log);
  expect(all[0]).toMatchObject({ type: "start", inLine: true });
  expect(all.slice(1).map((l) => (l.type === "phone" ? (l.at ?? "not known") : l.type))).toEqual([
    ...["camera", "board", "frame", "not known", "frame", "frame"],
    ...[[720, 360, 940], "frame", "frame", "frame", "frame"],
    ...[[400, 360, 940], "frame", "camera", "board", [400, 360, 940], "frame"],
  ]);
});

it("records what the page told the count, and which tip lay in line", async () => {
  const log = new CameraLog(memory().pieces, () => 5000);
  log.start({});
  log.told("over", { early: true });
  log.told("over");
  log.told("touched");
  const dart = { segment: "S5", x: -20, y: -101, confidence: 0.55 };
  log.leftOut({ dart, instead: { segment: "T20", x: 0, y: -103, confidence: 0.8 }, inLine: true });
  expect((await lines(log)).slice(1)).toMatchObject([
    { type: "told", what: "over", early: true },
    { t: 5000, type: "told", what: "over" },
    { type: "told", what: "touched" },
    { type: "left-out", inLine: true },
  ]);
});

it("records once that the last page ended without a goodbye, also when recording begins later", async () => {
  const lost = { after: 22_800.4, doing: "looking", looks: 190, ago: 612.7, soon: 2 } as const;
  const line = { t: 5000, type: "lost", after: 22_800, doing: "looking", looks: 190, ago: 613, soon: 2 };
  const later = new CameraLog(memory().pieces, () => 5000);
  later.lostPage(lost);
  later.start({});
  await later.stop();
  later.start({});
  expect((await lines(later)).filter((l) => l.type !== "start" && l.type !== "stop")).toEqual([line]);
  const now = new CameraLog(memory().pieces, () => 5000);
  now.start({});
  now.lostPage(lost);
  expect((await lines(now)).slice(1)).toEqual([line]);
});

it("records how light the board is", async () => {
  const log = new CameraLog(memory().pieces, () => 5000);
  log.light({ light: 1, dark: 1, noise: 1 });
  log.start({});
  log.light({ light: 171.52, dark: 32.13, noise: 2.449 });
  expect((await lines(log)).slice(1)).toEqual([{ t: 5000, type: "light", light: 171.5, dark: 32.1, noise: 2.4 }]);
});

it("says when it records by itself, also after the storage answered late, and no longer after that", async () => {
  vi.useFakeTimers();
  const { answer, pieces } = stuck();
  const log = new CameraLog(pieces);
  log.start({}, true);
  expect(log.current()).toMatchObject({ recording: true, quiet: true });
  void log.store();
  await vi.advanceTimersByTimeAsync(STORE_LIMIT_MS);
  expect(log.current().recording).toBe(false);
  answer();
  await vi.advanceTimersByTimeAsync(0);
  expect(log.current()).toMatchObject({ recording: true, quiet: true });
  void log.stop();
  expect(log.current()).toMatchObject({ recording: false, quiet: false });
  log.start({});
  expect(log.current()).toMatchObject({ recording: true, quiet: false });
});

it("writes the same in the log on this phone and in the one that goes to the server", async () => {
  const [a, b] = [new CameraLog(memory().pieces, () => 1), new CameraLog(memory().pieces, () => 1)];
  const both = bothLogs(a, b);
  for (const log of [a, b]) log.start({});
  both.lostPage({ after: 1, doing: "model", looks: 0, ago: 1, soon: 1 });
  both.frame(seen([0, -102, "T20", 0.9]), 1920, 1080);
  both.twenty({ said: "20", slant: 1 });
  both.saw({ type: "takeout" }, true);
  both.leftOut({ dart: { segment: "S1", x: 18, y: -128, confidence: 0.4 } });
  both.told("back");
  both.light({ light: 170, dark: 30, noise: 2 });
  both.sent({ type: "takeout", id: "o1", op: "o1", expect: { game: "g1", turn: 3, darts: 3 } });
  both.received({ type: "ack", op: "o1" });
  const all = await lines(a);
  expect(all.map((l) => l.type)).toEqual([
    ...["start", "lost", "camera", "board", "frame", "twenty", "saw", "left-out", "told", "light", "sent", "answer"],
  ]);
  expect(await lines(b)).toEqual(all);
  // Without a phone that sends it.
  bothLogs(a, undefined).light({ light: 1, dark: 1, noise: 1 });
  expect(await lines(a)).toHaveLength(13);
});
