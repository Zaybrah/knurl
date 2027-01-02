import { z } from "zod";
import { BoardPhoneSchema } from "./board-session";
import { BoardSchema, EnteredVisitSchema, ErrorCodeSchema, RoleSchema, RoomCodeSchema, SegmentSchema } from "./schemas";
import { AppVersionSchema, ModelFileSchema, pack, unpack } from "./training";

/**
 * The camera log of a phone that its owner turned on at /training, in parts. What the lines mean is in
 * docs/camera-log.md. Knurl's own camera page is the only sender.
 */

export const TRAINING_LOG_CONTENT_TYPE = "application/x-knurl-log";
/** The most bytes of the lines in one part. */
export const TRAINING_LOG_BYTES = 200_000;
/** The most lines in one part. A full one of a real log has about 1,500, and reading many more holds up the server. */
export const TRAINING_LOG_LINES = 5000;
/** The most bytes of one request: the lines and what belongs to them. */
export const TRAINING_LOG_REQUEST_BYTES = TRAINING_LOG_BYTES + 5_000;

/** Strict, and stored nowhere as it is: it only says where the lines belong. */
export const TrainingLogSchema = z.strictObject({
  room: RoomCodeSchema,
  /** All lines of a part are from this game. */
  game: z.string().regex(/^[\w-]{1,64}$/),
  /** Where this phone is, in a match between two homes: see TrainingPictureSchema. */
  atBoard: BoardSchema.optional(),
  /** How long ago the part was made, in ms: a phone that was offline sends it later. */
  age: z.number().int().min(0),
  /** What the phone's clock said then, as in the lines: every phone's clock is a little off. */
  at: z.number().int().min(0),
  /** See TrainingPictureSchema. */
  deletes: z.number().int().min(0),
});
export type TrainingLog = z.output<typeof TrainingLogSchema>;

const n = z.number();
const count = z.number().int().min(0);
const flag = z.boolean();
const point = z.tuple([n, n]);
const tip = z.tuple([n, n, SegmentSchema, n]);
const dart = z.object({ segment: SegmentSchema, x: n.optional(), y: n.optional(), confidence: n.optional() });
const op = count.optional();
const source = z.enum(["manual", "knurl-onnx", "other"]).optional();
/** Of ONNX Runtime. */
const build = z.enum(["asyncify", "jspi", "plain"]).optional();
const queued = { op, expect: z.object({ turn: count, darts: count }).optional() };

const cause = z.discriminatedUnion("type", [
  z.object({ type: z.literal("throw"), dart, source, ...queued }),
  z.object({ type: z.literal("visit"), visit: EnteredVisitSchema, ...queued }),
  z.object({ type: z.literal("takeout"), ...queued }),
  z.object({ type: z.literal("correct"), turn: count, index: count, dart }),
  z.object({ type: z.enum(["game.start", "game.abandon", "undo"]) }),
]);

const line = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.object({ t: count, type: z.literal(type), ...shape });

/**
 * Each field that a line may have. What isn't here is left out before it is stored, so that a mistake in the page can't
 * put a name or a room code on the server. A new field in the log has to be added here too: a test of the page says so.
 */
export const LogLineSchema = z.discriminatedUnion("type", [
  line("start", {
    format: count,
    version: AppVersionSchema.optional(),
    model: ModelFileSchema.optional(),
    inLine: flag.optional(),
  }),
  line("stop", {}),
  /**
   * What kind of phone it is, and its camera. Once, near the start, and only in the log that goes to the server by itself:
   * people share the one that they record. See `cleanLog`.
   */
  line("device", BoardPhoneSchema.shape),
  /** The last camera page on this phone ended without being closed or put away. */
  line("lost", {
    ...{ after: count, doing: z.enum(["runtime", "model", "looking", "check-loads", "check"]), looks: count },
    ...{ ago: count, soon: count },
  }),
  line("camera", {
    ...{ width: count, height: count, fps: n.optional() },
    ...{
      maxWidth: count.optional(),
      maxHeight: count.optional(),
      maxFps: n.optional(),
      backend: z.enum(["webgpu", "wasm"]),
      /** ONNX Runtime broke, and was loaded anew. */
      anew: z.literal(true).optional(),
      build,
      /** The build that it should be, and why it isn't that one. "broke": only in logs from before jspi was the usual one. */
      instead: build,
      why: z.enum(["browser", "start", "broke", "closed"]).optional(),
      /** Whether the browser hears at once that the graphics chip is done. "helped": it's late, and the page gets round that. */
      chip: z.enum(["ok", "late", "helped"]).optional(),
    },
  }),
  line("board", { points: z.array(point).length(4) }),
  /** Where the phone is, in mm from the bull (see PhonePlace). Without `at` it isn't known. */
  line("phone", { at: z.tuple([n, n, n]).optional() }),
  line("frame", {
    ms: n,
    /** In ms: copying the frame (not in `ms`), making the small picture, the network, and finding the points. */
    parts: z.tuple([n, n, n, n]).optional(),
    /**
     * A computer looked for this phone. In ms: making the picture for it, sending that and getting the answer, opening it there,
     * and the look. The third of `parts` has all of it.
     */
    far: z.tuple([n, n, n, n]).optional(),
    ...{ board: flag, tips: z.array(tip).max(20), others: z.array(tip).max(20).optional() },
  }),
  /** From now on this phone looks itself, or a computer does that for it. Each look says it too: see `far`. */
  line("who", {
    by: z.enum(["phone", "computer"]),
    why: z.enum(["empty", "gone", "slow", "often", "over", "off"]),
  }),
  line("twenty", {
    ...{
      what: z.enum(["check", "said", "another", "again", "none", "follows", "sagged"]),
      slant: n,
      turned: z.array(n.nullable()).max(6).optional(),
    },
    ...{ sure: z.array(n.nullable()).max(6).optional(), agrees: flag.optional(), counts: flag.optional() },
    why: z
      .enum([
        ...(["slanted", "another", "steady", "surer"] as const),
        ...(["slow", "failed", "gave-up", "missing", "off", "none"] as const),
      ])
      .optional(),
    /** It counts because somebody said it before, and the check finds the same as then. */
    kept: z.literal(true).optional(),
    /** It went on counting during this check. */
    beside: z.literal(true).optional(),
    /** How far the board has moved since it was last approved. */
    mm: n.optional(),
    ...{ ms: n.optional(), loadMs: n.optional(), on: z.enum(["webgpu", "wasm"]).optional() },
    /** It was so many ms before this log began. */
    ago: count.optional(),
  }),
  line("saw", {
    what: z.enum(["dart", "takeout", "unsure", "aside"]),
    ...{ segment: SegmentSchema.optional(), confidence: n.optional(), newVisit: flag.optional() },
    ...{ covered: flag.optional(), unsure: flag.optional(), goneFor: n.optional(), aside: flag.optional() },
    counts: flag,
  }),
  /** A tip that doesn't count because `instead` came into view with it. Without `instead` it counts after all. */
  line("left-out", { dart, instead: dart.optional(), inLine: z.literal(true).optional() }),
  /** What the page told the camera's own count (see visitEnds.ts in the web app). */
  line("told", {
    what: z.enum(["over", "back", "touched", "new-game"]),
    ...{ early: z.literal(true).optional(), landing: z.literal(true).optional() },
  }),
  line("light", { light: n, dark: n, noise: n }),
  line("sent", {
    ...{ what: z.enum(["throw", "takeout"]), op, dart: dart.optional(), source },
    ...{ visit: count.optional(), nth: count.optional(), seq: count.optional() },
    ...{ turn: count.optional(), darts: count.optional() },
  }),
  line("answer", { op, result: z.enum(["merged", "held", "late"]).optional() }),
  line("refused", { op, code: ErrorCodeSchema }),
  line("state", {
    ...{ seq: count, game: count.optional(), turn: count.optional(), player: count.optional() },
    darts: z.union([z.array(SegmentSchema).max(3), EnteredVisitSchema]).optional(),
    /** Those darts are the computer's: none of them was ever in the board. */
    computer: z.literal(true).optional(),
    /** It is the turn of the other home, in a match between two. Its darts, and who changed what in it, aren't in the log. */
    elsewhere: z.literal(true).optional(),
    ...{ fourthDart: count.optional(), dartsOut: count.optional(), cause: cause.optional(), by: RoleSchema.optional() },
    /** With the cause "undo": somebody said that this was never a dart. */
    noDart: dart.optional(),
  }),
]);
export type LogLine = z.output<typeof LogLineSchema>;

export interface CleanLog {
  /** One JSON object per line, with only the fields that are listed here. */
  text: string;
  lines: number;
  /** Lines that aren't one of the log, or are cut off. */
  leftOut: number;
  /** What the phone's clock said at the earliest line. */
  from: number;
}

/**
 * Null when nothing in it is a line of the log, or when it has too many. `mayName`: whether it may say what kind of phone it
 * is. Without that the line goes, and isn't counted: nothing is wrong with it.
 */
export function cleanLog(text: string, mayName = true): CleanLog | null {
  const kept: LogLine[] = [];
  let leftOut = 0;
  // One more for what comes after the last line.
  const all = text.split("\n", TRAINING_LOG_LINES + 2);
  if (all.length > TRAINING_LOG_LINES + 1) return null;
  for (const raw of all) {
    if (raw === "") continue;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      json = null;
    }
    const known = LogLineSchema.safeParse(json);
    if (!known.success) leftOut++;
    else if (mayName || known.data.type !== "device") kept.push(known.data);
  }
  if (kept.length === 0) return null;
  return {
    text: kept.map((l) => `${JSON.stringify(l)}\n`).join(""),
    ...{ lines: kept.length, leftOut, from: kept.reduce((least, l) => Math.min(least, l.t), Infinity) },
  };
}

/** One request: the length of the JSON in 4 bytes, the JSON, and the lines in UTF-8. */
export const packLog = (info: z.input<typeof TrainingLogSchema>, lines: Uint8Array): Uint8Array<ArrayBuffer> =>
  pack(info, lines);

/** The lines as they came: they still have to go through cleanLog. */
export function unpackLog(body: Uint8Array): { info: TrainingLog; lines: Uint8Array } | null {
  const parts = unpack(TrainingLogSchema, body);
  return parts && parts.rest.length <= TRAINING_LOG_BYTES ? { info: parts.info, lines: parts.rest } : null;
}
