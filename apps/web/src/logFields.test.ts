/**
 * The server keeps only the fields of a camera log that are in its list, and throws away the rest without a word. So each
 * kind of line that the page can write goes through that list here, with every field it can have.
 */
import type { DetectionResult } from "@knurl/detector-onnx";
import { ServerMessageSchema, toSnapshot, type Cause, type ServerMessage } from "@knurl/protocol";
import type { DetectorEvent } from "@knurl/protocol/detector";
import { cleanLog, LogLineSchema } from "@knurl/protocol/training-log";
import { newGame, takeout, throwDart } from "@knurl/rules";
import { expect, it } from "vitest";
import { CameraLog } from "./cameraLog";
import type { QueuedCommand } from "./pending";

type State = Extract<ServerMessage, { type: "state" }>;
/** What a `state` says that the log leaves out on purpose. A new field goes into the log, or here. */
const NOT_LOGGED: readonly string[] = [
  ...["fourthDarts", "waitsForDarts", "waitsForNext", "held", "dartsLeft"],
  // Before a game, and none of its darts are for the pictures or the figures.
  ...["bull", "setup", "applied"],
];

/** In the list because every dart in it has the same fields. No camera is sure about a dart that a person changed. */
const NEVER_WRITTEN: readonly string[] = [":state.cause:correct.dart.confidence", ":state.noDart.confidence"];

const dart = { segment: "T20", x: 1.2, y: -102.4 } as const;
const expects = { game: "g", turn: 1, darts: 0 };
const queued = { id: "o1", op: "o1", expect: expects };
const view = { id: "cam", visit: 2, dart: 3, seq: 4 };
const config = {
  ...({ kind: "x01", players: ["Computer", "Ann"], startScore: 501, inMode: "straight", outMode: "double" } as const),
  ...{ legs: 1, computer: { player: 0, average: 40 } },
};
const itsTurn = throwDart(newGame({ ...config, players: [...config.players] }), { segment: "S5" });
const annsTurn = toSnapshot("g", takeout(itsTurn));
const entered = { ...annsTurn, turns: [...annsTurn.turns.slice(0, -1), { total: 0, darts: 2, bust: true as const }] };

/** One of each. The types say when one is missing. */
const CAUSES: { [Type in Cause["type"]]: Extract<Cause, { type: Type }> } = {
  "game.start": { type: "game.start", config: annsTurn.config },
  "game.abandon": { type: "game.abandon" },
  throw: { type: "throw", dart: { ...dart, confidence: 0.9 }, source: "knurl-onnx", view, ...queued },
  visit: { type: "visit", visit: { total: 0, darts: 2, bust: true }, ...queued },
  takeout: { type: "takeout", view, ...queued },
  correct: { type: "correct", turn: 0, index: 1, dart: { ...dart }, takesNone: true },
  undo: { type: "undo" },
};
const stateAfter = (command: Cause, game: State["game"]): Required<State> => ({
  ...{
    type: "state",
    seq: 9,
    game,
    fourthDart: 1,
    dartsOut: 1,
    waitsForDarts: 1,
    applied: ["o1"],
    ...{
      fourthDarts: [{ turn: 1, dart: { ...dart } }],
      waitsForNext: 1,
      held: { turn: 1, darts: 1, complete: true },
      dartsLeft: [1],
      bull: { id: "b", config: annsTurn.config, round: 0, throwers: [0, 1], distances: [null, null], measures: true },
      setup: annsTurn.config,
    },
  },
  cause: { command, by: { clientId: "c", role: "camera" }, noDart: { ...dart } } satisfies Required<
    NonNullable<State["cause"]>
  >,
});
const EVENTS: DetectorEvent[] = [
  { type: "dart", dart: { ...dart, confidence: 0.9 }, newVisit: true },
  { type: "takeout", covered: true },
  { type: "unsure", unsure: true, goneFor: 900 },
  { type: "aside", aside: true },
];
const tip = { boardX: 1.2, boardY: -102.4, segment: "T20", confidence: 0.9 };
const look = {
  ...{ boardFound: true, totalMs: 41, backend: "wasm", darts: [tip], others: [tip] },
  times: { copy: 9, picture: 21, network: 18, points: 2 },
  far: { make: 12, send: 30, open: 3, look: 40 },
  calibration: [1, 2, 3, 4].map((n) => ({ x: 100 * n, y: 50 * n, confidence: 0.9 })),
} as unknown as DetectionResult;

/** Every line that the page can write. */
async function everything(): Promise<string> {
  const pieces: string[] = [];
  const log = new CameraLog({
    add: (text) => Promise.resolve(pieces.push(text)),
    list: () => Promise.resolve([]),
    remove: () => Promise.resolve(),
    read: () => Promise.resolve(pieces),
  });
  log.twenty({ slant: 1.4, none: "slow" });
  log.start({ version: "abc1234", model: "knurl-darts-0.3.0.onnx", inLine: true });
  const large = { width: 4000, height: 3000 };
  log.device({
    ...{
      browser: "Chrome",
      browserVersion: "143",
      system: "Android",
      systemVersion: "15",
      model: "Pixel 8",
      inApp: false,
    },
    camera: { backs: 3, nth: 1, kind: "main", most: large, gave: large },
  });
  log.lostPage({ after: 22_800, doing: "looking", looks: 190, ago: 600, soon: 2 });
  const size = { width: 1920, height: 1080, fps: 30 };
  const runs = { build: "asyncify", instead: "jspi", why: "start", chip: "helped" } as const;
  log.frame(look, 1920, 1080, () => ({ now: size, most: size }), true, runs, { x: 720, y: 360, z: 940 });
  log.who("computer", "empty");
  log.light({ light: 171.5, dark: 32.1, noise: 2.4 });
  log.twenty({
    ...{ slant: 1.4, turned: [1.5, null], sure: [0.91, null], agrees: false, why: "another", counts: false },
    ...{ ms: 812, loadMs: 2100, on: "webgpu" },
  });
  log.twenty({ slant: 1.4, turned: [1.5], sure: [0.9], agrees: false, why: "steady", counts: true, kept: true });
  const beside = { counts: true, beside: true, mm: 10.4 } as const;
  log.twenty({ slant: 1.4, turned: [1.5], sure: [0.9], agrees: true, ...beside });
  log.twenty({ slant: 1.4, mm: 4.2 });
  log.twenty({ slant: 1.4, mm: 30.2, sagged: true });
  log.twenty({ slant: 1.4, said: "20" });
  log.twenty({ slant: 1.4, said: "another" });
  log.twenty({ slant: 1.4, said: "again" });
  log.twenty({ slant: 1.4, none: "slow" });
  for (const e of EVENTS) log.saw(e, true);
  log.leftOut({ dart: { ...dart, confidence: 0.4 }, instead: { ...dart, confidence: 0.7 }, inLine: true });
  log.told("over", { early: true, landing: true });
  log.told("touched");
  const throws = { type: "throw", dart: { ...dart, confidence: 0.9 }, source: "knurl-onnx", view, ...queued };
  log.sent(throws as QueuedCommand);
  log.sent({ type: "takeout", view, ...queued });
  log.received({ type: "ack", op: "o1", result: "merged" });
  log.received({ type: "error", code: "game-moved", message: "It moved on", id: "o1" });
  for (const command of Object.values(CAUSES)) log.received(stateAfter(command, annsTurn));
  log.received(stateAfter(CAUSES.undo, entered));
  log.received(stateAfter(CAUSES.undo, toSnapshot("g", itsTurn)));
  // Ann throws at board 2, and this phone is at no board.
  const elsewhere = { ...annsTurn, config: { ...annsTurn.config, boards: [1, 2] } };
  log.received(stateAfter(CAUSES.undo, elsewhere));
  await log.stop();
  return pieces.join("");
}

/** Of a schema, as far as this needs it. */
interface Part {
  def: { type: string; innerType?: Part; element?: Part; values?: string[]; entries?: Record<string, string> };
  shape?: Record<string, Part>;
  options?: Part[];
}
/** "state.cause:throw.dart.x": each field that the list has, with the kinds that it can be in. */
function listed(part: Part, at = ""): string[] {
  const { def, shape, options } = part;
  if (def.innerType) return listed(def.innerType, at);
  if (def.element) return listed(def.element, at);
  if (def.type === "union") return options!.flatMap((o) => listed(o, at));
  if (!shape) return [];
  const kind = shape["type"]?.def;
  const kinds = kind ? (kind.values ?? Object.values(kind.entries!)).map((k) => `${at}:${k}`) : [at];
  return kinds.flatMap((k) =>
    Object.entries(shape).flatMap(([name, inner]) => [`${k}.${name}`, ...listed(inner, `${k}.${name}`)]),
  );
}
/** The same of what was written. */
function written(value: unknown, at = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((v) => written(v, at));
  if (typeof value !== "object" || value === null) return [];
  const kind = "type" in value ? `${at}:${String(value.type)}` : at;
  return Object.entries(value).flatMap(([name, inner]) => [`${kind}.${name}`, ...written(inner, `${kind}.${name}`)]);
}
const once = (all: string[]) => [...new Set(all)].sort();
const linesOf = (text: string) =>
  text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);

it("keeps every field of every line when it goes to the server", async () => {
  const text = await everything();
  const clean = cleanLog(text)!;
  expect(clean.leftOut).toBe(0);
  expect(linesOf(clean.text)).toEqual(linesOf(text));
});

it("tries every kind of line and every field that the server's list has", async () => {
  const list = once(listed(LogLineSchema as unknown as Part));
  // Otherwise this says nothing.
  for (const field of [":state.cause:throw.dart.x", ":state.noDart.segment", ":frame.others", ":sent.dart.confidence"])
    expect(list).toContain(field);
  expect(once(written(linesOf(await everything())))).toEqual(list.filter((f) => !NEVER_WRITTEN.includes(f)));
});

it("puts every field of a `state` in the log, or leaves it out on purpose", async () => {
  const { shape } = ServerMessageSchema.options.find((o) => o.shape.type.value === "state") as unknown as Part;
  const fields = Object.keys(shape!);
  const given = stateAfter(CAUSES.undo, annsTurn);
  // A field that the protocol got since: it belongs in the log or in NOT_LOGGED.
  expect(Object.keys(given).sort()).toEqual([...fields].sort());
  expect(Object.keys(given.cause).sort()).toEqual(Object.keys(shape!["cause"]!.def.innerType!.shape!).sort());
  const line = linesOf(await everything()).find((l) => l["type"] === "state" && l["noDart"]);
  expect(fields.filter((f) => !(f in line!))).toEqual(NOT_LOGGED.filter((f) => fields.includes(f)));
  expect(Object.keys(line!)).toEqual(expect.arrayContaining(["cause", "by", "noDart"]));
});
