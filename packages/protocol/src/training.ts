import { z } from "zod";
import { BoardSchema, RoomCodeSchema, SegmentSchema } from "./schemas";

/**
 * Training pictures: what a camera phone sends when its owner lets it save pictures of the board.
 * Knurl's own camera page is the only sender, so this isn't part of the open event protocol.
 */

/**
 * What somebody read before a yes. A page sends it along with the yes, as it stood there. A yes only counts for what its own
 * text said, so what it covers is kept with each picture.
 * - `text`: 1 is the one from before there were numbers. It goes up when what the texts promise changes.
 * - `ai`: the AI services that were named as those who see it too, or null.
 */
export const YES_TEXT = 2;
export const AI_NAMES = 200;
const ToldSchema = z.strictObject({
  text: z.number().int().min(2).max(1000),
  ai: z.string().min(1).max(AI_NAMES).nullable(),
});
export interface Told {
  text: number;
  ai: string | null;
}
export const OLD_TEXT: Told = { text: 1, ai: null };
/** As a page sent it. A page that says nothing, or something else, showed the old one. */
export const toldBy = (sent: unknown): Told => ToldSchema.safeParse(sent).data ?? OLD_TEXT;
/**
 * With each picture and log: what the yes was to when it was made, because it can wait while somebody says yes to another
 * text. In a header: a server from before this refuses a picture with something in it that it doesn't know.
 */
export const TOLD_HEADER = "knurl-told";
export const toldHeader = (told: Told): string => encodeURIComponent(JSON.stringify(told));
export function toldInHeader(sent: unknown): Told {
  try {
    return typeof sent === "string" ? toldBy(JSON.parse(decodeURIComponent(sent))) : OLD_TEXT;
  } catch {
    return OLD_TEXT;
  }
}

/** The longest side of a picture, in pixels. */
export const TRAINING_PICTURE_SIDE = 1080;
/** The most bytes of one request: the picture and what belongs to it. */
export const TRAINING_REQUEST_BYTES = 1_500_000;
/** The most bytes of the JSON in it: a real one has about 2,000. Reading a much larger one would hold up the server. */
const INFO_BYTES = 64_000;
export const TRAINING_CONTENT_TYPE = "application/x-knurl-picture";

/**
 * Why a picture was made: the camera counted a dart, saw the darts come out, or saw an empty board; a person changed
 * the score; or the board couldn't be found.
 */
export const TrainingReasonSchema = z.enum(["dart", "out", "empty", "person", "no-board"]);
export type TrainingReason = z.infer<typeof TrainingReasonSchema>;

const place = z
  .number()
  .min(-TRAINING_PICTURE_SIDE)
  .max(2 * TRAINING_PICTURE_SIDE);
const confidence = z.number().min(0).max(1);
/**
 * The app's version: a commit, a number such as 2026.12.1, or "dev" for a build without one. Whoever builds it can choose
 * another text, which can say who that is. So anything else is only "other".
 */
export const AppVersionSchema = z
  .string()
  .regex(/^([0-9a-f]{7,40}|v?\d{1,4}(\.\d{1,3}){1,2}|dev)$/)
  .catch("other");
/** The model's file. */
export const ModelFileSchema = z
  .string()
  .regex(/^knurl-darts-\d{1,3}(\.\d{1,3}){2}\.onnx$/)
  .catch("other");

/** Strict, so that nothing is ever stored that isn't listed here. Points are in the picture's own pixels. */
export const TrainingPictureSchema = z.strictObject({
  /** Only to find the evening it belongs to. Never stored with the picture. */
  room: RoomCodeSchema,
  game: z.string().regex(/^[\w-]{1,64}$/),
  /** Where this phone is, in a match between two homes. Each board has evenings of its own, and without it the server refuses. */
  atBoard: BoardSchema.optional(),
  /** Whose darts are in it: the turn's number in the game. */
  turn: z.number().int().min(0).max(10_000),
  /**
   * For a dart the camera counted: which one of the visit. Not when the phone can't know that, because it
   * hasn't seen the board empty since saving or the camera began.
   */
  dart: z.number().int().min(1).max(9).optional(),
  why: TrainingReasonSchema,
  /** How long ago it was made, in ms: a phone that was offline sends it later. */
  age: z.number().int().min(0),
  /**
   * Where the model saw the board's four points: top, bottom, left and right. Null when it didn't, and then the picture
   * is the whole middle of the camera's view, whatever the reason: the owner checks those for people first.
   */
  board: z
    .array(z.strictObject({ x: place, y: place, confidence }))
    .length(4)
    .nullable(),
  tips: z.array(z.strictObject({ x: place, y: place, segment: SegmentSchema, confidence })).max(20),
  /**
   * The number the phone had when it was made. The server gives it one with its key and another one after each delete of
   * all its pictures, and says it in every answer. With another number the picture can be from before a delete, whatever
   * the clocks say.
   */
  deletes: z.number().int().min(0),
  /** The camera stands somewhere else than at the picture before. */
  moved: z.boolean(),
  model: ModelFileSchema,
  app: AppVersionSchema,
});
export type TrainingPicture = z.output<typeof TrainingPictureSchema>;

/** The length of the JSON in 4 bytes, the JSON, and what goes with it. Everything in the JSON is plain ASCII. */
export function pack(info: object, rest: Uint8Array): Uint8Array<ArrayBuffer> {
  const json = Uint8Array.from(JSON.stringify(info), (c) => c.charCodeAt(0));
  const out = new Uint8Array(4 + json.length + rest.length);
  new DataView(out.buffer).setUint32(0, json.length);
  out.set(json, 4);
  out.set(rest, 4 + json.length);
  return out;
}

/** Null when it is cut off, or the JSON isn't what the schema says. */
export function unpack<T extends z.ZodType>(
  schema: T,
  body: Uint8Array,
): { info: z.output<T>; rest: Uint8Array } | null {
  if (body.length < 4) return null;
  const length = new DataView(body.buffer, body.byteOffset, 4).getUint32(0);
  if (length > INFO_BYTES || length > body.length - 4) return null;
  let json: unknown;
  try {
    json = JSON.parse(Array.from(body.subarray(4, 4 + length), (c) => String.fromCharCode(c)).join(""));
  } catch {
    return null;
  }
  const info = schema.safeParse(json);
  return info.success ? { info: info.data, rest: body.subarray(4 + length) } : null;
}

export const packPicture = (info: z.input<typeof TrainingPictureSchema>, jpeg: Uint8Array): Uint8Array<ArrayBuffer> =>
  pack(info, jpeg);

export function unpackPicture(body: Uint8Array): { info: TrainingPicture; jpeg: Uint8Array } | null {
  const parts = unpack(TrainingPictureSchema, body);
  return parts && { info: parts.info, jpeg: parts.rest };
}
