import { expect, it } from "vitest";
import {
  cleanLog,
  packLog,
  TRAINING_LOG_BYTES,
  TRAINING_LOG_LINES,
  TrainingLogSchema,
  unpackLog,
} from "./training-log";

const info = { room: "K7QP2M", game: "g_0123456789ab", age: 120, at: 1_766_000_000_000, deletes: 3 };
const LINES = [
  { t: 1000, type: "start", format: 2, version: "d374dbc", model: "knurl-darts-0.3.0.onnx" },
  { t: 1001, type: "camera", width: 1920, height: 1080, fps: 30, maxWidth: 4032, maxHeight: 3024, backend: "webgpu" },
  {
    t: 1002,
    type: "board",
    points: [
      [1, 2],
      [3, 4],
      [5, 6],
      [7, 8],
    ],
  },
  { t: 1003, type: "frame", ms: 90, board: true, tips: [[1.2, -102.4, "T20", 0.912]], others: [[0, 0, "DB", 0.2]] },
  { t: 1004, type: "twenty", what: "check", slant: 1.5, turned: [1.4, null], agrees: false, counts: false },
  { t: 1005, type: "saw", what: "dart", segment: "T20", confidence: 0.91, newVisit: true, counts: true },
  {
    t: 1006,
    type: "sent",
    what: "throw",
    op: 1,
    dart: { segment: "T20", x: 1.2, y: -102.4 },
    source: "knurl-onnx",
    visit: 0,
    nth: 1,
    seq: 4,
    turn: 0,
    darts: 0,
  },
  { t: 1007, type: "answer", op: 1, result: "merged" },
  { t: 1008, type: "refused", op: 1, code: "game-moved" },
  {
    t: 1009,
    type: "state",
    seq: 5,
    game: 1,
    turn: 0,
    player: 0,
    darts: ["T20"],
    cause: { type: "correct", turn: 0, index: 0, dart: { segment: "S1" } },
    by: "remote",
  },
  { t: 1010, type: "state", seq: 6, game: 1, turn: 1, player: 1, darts: { total: 60, darts: 3 } },
  { t: 1010, type: "state", seq: 7, game: 1, turn: 2, player: 2, darts: ["S5"], computer: true },
  {
    ...{
      t: 1010,
      type: "state",
      seq: 8,
      game: 1,
      turn: 2,
      player: 2,
      darts: [],
      cause: { type: "undo" },
      by: "camera",
    },
    noDart: { segment: "S11", x: -129, y: 1.2 },
  },
  { t: 1011, type: "stop" },
  { t: 1012, type: "light", light: 171.5, dark: 32.1, noise: 2.4 },
  { t: 1013, type: "start", format: 2, inLine: false },
  { t: 1014, type: "phone", at: [720, 360, 940] },
  { t: 1015, type: "phone" },
  { t: 1016, type: "left-out", dart: { segment: "S5" }, instead: { segment: "T20" }, inLine: true },
  { t: 1017, type: "told", what: "over", early: true, landing: true },
  {
    ...{ t: 1018, type: "device", browser: "Chrome", browserVersion: "143", system: "Android", systemVersion: "15" },
    ...{
      model: "Pixel 8",
      inApp: false,
      camera: { backs: 3, nth: 1, kind: "main", gave: { width: 1920, height: 1080 } },
    },
  },
];
const textOf = (lines: object[]) => lines.map((l) => JSON.stringify(l) + "\n").join("");

it("packs a part of the log with where it belongs, and takes it apart again", () => {
  const text = textOf(LINES);
  const bytes = Uint8Array.from(text, (c) => c.charCodeAt(0));
  expect(unpackLog(packLog(info, bytes))).toEqual({ info, lines: bytes });
  expect(cleanLog(text)).toEqual({ text, lines: LINES.length, leftOut: 0, from: 1000 });
});

it("leaves out every field that isn't listed, however deep, and every value that could hold a name", () => {
  const dirty = LINES.map((l) => {
    const cause =
      "cause" in l && l.cause ? { cause: { ...l.cause, name: "Ann", dart: { segment: "S1", name: "Ann" } } } : {};
    return { ...l, player_name: "Ann", room: "K7QP2M", ...cause };
  });
  expect(cleanLog(textOf(dirty))).toMatchObject({ text: textOf(LINES), leftOut: 0 });
  for (const wrong of [
    { t: 1, type: "note", text: "Ann" },
    { ...LINES[1], backend: "Ann" },
    { ...LINES[3], tips: [[1, 2, "Ann", 0.5]] },
    { ...LINES[6], source: "Ann" },
    { ...LINES[8], code: "Ann" },
    { ...LINES[9], by: "Ann" },
    { ...LINES[9], darts: ["Ann"] },
    { t: 1, type: "device", model: "Ann's phone; nl-nl" },
    { t: 1, type: "device", camera: { label: "Ann's iPhone Camera" } },
    "Ann",
    null,
  ])
    expect(cleanLog(textOf([LINES[11]!, wrong as object])), JSON.stringify(wrong)).toMatchObject({
      ...{ text: textOf([LINES[11]!]), lines: 1, leftOut: 1 },
    });
});

it("leaves out what kind of phone it is when nobody was told about that", () => {
  const without = LINES.filter((l) => l.type !== "device");
  expect(cleanLog(textOf(LINES), false)).toMatchObject({ text: textOf(without), leftOut: 0, lines: LINES.length - 1 });
});

it("keeps the lines before one that is cut off, and takes nothing that has none", () => {
  const text = textOf(LINES);
  expect(cleanLog(text.slice(0, -5))).toMatchObject({ lines: LINES.length - 1, leftOut: 1 });
  for (const nothing of ["", "\n", "Ann", "<html>"]) expect(cleanLog(nothing)).toBeNull();
});

it("keeps no version or file name that isn't one", () => {
  const start = (more: object) => cleanLog(textOf([{ t: 1, type: "start", format: 2, ...more }]))!.text;
  for (const known of ["d374dbc", "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d", "2026.12.1", "v1.2", "dev"])
    expect(start({ version: known })).toBe(textOf([{ t: 1, type: "start", format: 2, version: known }]));
  for (const private_ of [
    "Gerrit",
    "Jan-Willem_de.Vries",
    "ROOM22",
    "192.168.1.10",
    "home.example.nl",
    "Ann's phone",
    7,
  ])
    expect(start({ version: private_, model: private_ })).toBe(
      textOf([{ t: 1, type: "start", format: 2, version: "other", model: "other" }]),
    );
  expect(start({})).toBe(textOf([{ t: 1, type: "start", format: 2 }]));
});

it("says when the earliest line was, and reads no part with too many lines", () => {
  expect(
    cleanLog(
      textOf([
        { t: 7, type: "stop" },
        { t: 5, type: "stop" },
        { t: 6, type: "stop" },
      ]),
    )!.from,
  ).toBe(5);
  const stops = (n: number) => textOf(Array.from({ length: n }, () => ({ t: 1, type: "stop" })));
  expect(cleanLog(stops(TRAINING_LOG_LINES))!.lines).toBe(TRAINING_LOG_LINES);
  expect(cleanLog(stops(TRAINING_LOG_LINES + 1))).toBeNull();
  expect(cleanLog(textOf([{ t: 1, type: "stop" }]) + "\n".repeat(TRAINING_LOG_LINES))).toBeNull();
});

it("refuses a request that is cut off, or with more lines than fit in one part", () => {
  const most = new Uint8Array(TRAINING_LOG_BYTES);
  expect(unpackLog(packLog(info, most))).not.toBeNull();
  expect(unpackLog(packLog(info, new Uint8Array(TRAINING_LOG_BYTES + 1)))).toBeNull();
  expect(unpackLog(packLog(info, most).subarray(0, 40))).toBeNull();
});

it("takes nothing extra beside the lines", () => {
  for (const wrong of [{ player: "Ann" }, { game: "Ann & Bob" }, { room: "Ann's" }, { age: -1 }, { at: 0.5 }])
    expect(TrainingLogSchema.safeParse({ ...info, ...wrong }).success, JSON.stringify(wrong)).toBe(false);
});
