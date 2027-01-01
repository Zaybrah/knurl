import { z } from "zod";
import { SegmentSchema } from "./schemas";
import { AppVersionSchema, ModelFileSchema, pack, unpack } from "./training";

/**
 * A board session: somebody sends photos of their own empty board and pictures of darts in it, and points out the darts.
 * It has no room, game or score. Knurl's own page is the only sender.
 */

/** The longest side of a picture, in pixels: a photo from the phone's own camera, cut out around the board. */
export const BOARD_PICTURE_SIDE = 3200;
export const BOARD_PICTURE_BYTES = 3_500_000;
/** The most bytes of one request: the picture and what belongs to it. */
export const BOARD_REQUEST_BYTES = BOARD_PICTURE_BYTES + 100_000;
export const BOARD_TURNS = 20;
/** So long pictures can be made in a session, and after that sent. */
export const BOARD_TAKES_MS = 2 * 3_600_000;
export const BOARD_MARKS_MS = 2 * 24 * 3_600_000;

/** Chosen by the phone, so that it's the same session when the answer got lost and it asks again. */
export const BoardSessionIdSchema = z.string().regex(/^[0-9a-f]{12}$/);
/**
 * Which picture of the session it is: a photo of the empty board, or one of a turn. `turn-3-0` is the empty board just before
 * the first dart of that turn, from where the phone stands: next to it a dart can be found that is half hidden. The phone
 * makes the others whenever something changed and is still again, so it doesn't know how many darts are in them.
 */
export const BoardPlaceSchema = z.string().regex(/^(photo-[1-4]|turn-([1-9]|1\d|20)-[0-5])$/);

const place = z
  .number()
  .min(-BOARD_PICTURE_SIDE)
  .max(2 * BOARD_PICTURE_SIDE);
const confidence = z.number().min(0).max(1);

/** Strict, so that nothing is ever stored that isn't listed here. Points are in the picture's own pixels. */
export const BoardPictureSchema = z.strictObject({
  session: BoardSessionIdSchema,
  place: BoardPlaceSchema,
  /** How long ago it was made, in ms: in the session itself. */
  age: z
    .number()
    .int()
    .min(0)
    .max(BOARD_TAKES_MS + BOARD_MARKS_MS),
  /** See TrainingPictureSchema. */
  deletes: z.number().int().min(0),
  /**
   * The four points that the model found: top, bottom, left and right. Null when it didn't find the board in a photo: then a
   * person put the square around it.
   */
  board: z
    .array(z.strictObject({ x: place, y: place, confidence }))
    .length(4)
    .nullable(),
  /** What the model took for darts. Nobody in the session hears of it. */
  tips: z.array(z.strictObject({ x: place, y: place, segment: SegmentSchema, confidence })).max(20),
  /** How large the whole picture was that this one is cut out of: what the camera gave, or the photo. */
  from: z.strictObject({ width: z.number().int().min(1).max(20_000), height: z.number().int().min(1).max(20_000) }),
  model: ModelFileSchema,
  app: AppVersionSchema,
});
export type BoardPicture = z.output<typeof BoardPictureSchema>;

/** Where the point of a dart goes into the board. "hidden": something is in front of it, and the person says where it must be. */
const mark = z.discriminatedUnion("is", [
  z.strictObject({ is: z.enum(["seen", "hidden"]), x: place, y: place }),
  /** It is in the board, and nobody can say where its point is. */
  z.strictObject({ is: z.literal("unseen") }),
]);
/**
 * One dart, as a person pointed it out. Nothing is overwritten: what somebody says after another question comes after it.
 * - `why`: "score": the number of the mark before wasn't right. "apart": the model's own point was elsewhere, which the page
 *   didn't say. "count": the page asked whether there is another one.
 * - `mark`: null: it was taken away. The same as the one before: it was right.
 */
const dart = z.strictObject({
  marks: z
    .array(z.strictObject({ why: z.enum(["first", "score", "apart", "count"]), mark: mark.nullable() }))
    .min(1)
    .max(6),
  /** What the last mark comes to, and whether the person says that this is right. */
  score: z.strictObject({ segment: SegmentSchema, right: z.boolean() }).optional(),
});

/** What a person pointed out in one turn, in the picture of `place`: the last one of that turn. */
export const BoardMarksSchema = z.strictObject({
  session: BoardSessionIdSchema,
  turn: z.number().int().min(1).max(BOARD_TURNS),
  place: BoardPlaceSchema,
  darts: z.array(dart).max(6),
  /** So many were thrown, and aren't in the board. */
  out: z.number().int().min(0).max(3).optional(),
  /** The page asked whether there is another one, and this was the answer. */
  more: z.boolean().optional(),
});
export type BoardMarks = z.output<typeof BoardMarksSchema>;

export const packBoardPicture = (info: z.input<typeof BoardPictureSchema>, jpeg: Uint8Array): Uint8Array<ArrayBuffer> =>
  pack(info, jpeg);

export function unpackBoardPicture(body: Uint8Array): { info: BoardPicture; jpeg: Uint8Array } | null {
  const parts = unpack(BoardPictureSchema, body);
  return parts && { info: parts.info, jpeg: parts.rest };
}

/**
 * What stands before the yes to a session: see YES_TEXT, with a number of its own, because games and the link for one phone ask
 * something else. From `NAMES_PHONE` on all of them say what is kept about the phone.
 */
export const BOARD_YES_TEXT = 3;
export const NAMES_PHONE = 3;

const version = z
  .string()
  .regex(/^\d{1,4}(\.\d{1,4})?$/)
  .optional();
const size = z
  .strictObject({ width: z.number().int().min(1).max(20_000), height: z.number().int().min(1).max(20_000) })
  .optional();
const fewCameras = z.number().int().min(1).max(20).optional();
/**
 * What kind of phone it is, to find out on which ones the camera works well. Only these parts, and what isn't certain is left
 * out. Never what a browser says about itself as a whole: that can have the language and the provider in it. And never the
 * name or the id of a camera: somebody's name can be in the one, and the other recognises the device.
 */
export const BoardPhoneSchema = z.strictObject({
  browser: z.enum(["Chrome", "Safari", "Firefox", "Edge", "Samsung Internet", "Opera"]).optional(),
  browserVersion: version,
  system: z.enum(["Android", "iOS", "iPadOS", "Windows", "macOS", "Linux"]).optional(),
  systemVersion: version,
  model: z
    .string()
    .regex(/^[A-Za-z0-9][\w ()+.-]{0,39}$/)
    .optional(),
  /** The page was open inside another app, such as WhatsApp. */
  inApp: z.boolean().optional(),
  camera: z
    .strictObject({
      /** How many there are on the back, and which of those it was: 1 is the first. */
      ...{ backs: fewCameras, nth: fewCameras },
      /** "switches": it chooses between its lenses by itself. */
      kind: z.enum(["main", "wide-angle", "telephoto", "switches"]).optional(),
      /** The largest picture that it says it can give, and what it gave. */
      ...{ most: size, gave: size },
    })
    .optional(),
});
export type BoardPhone = z.output<typeof BoardPhoneSchema>;

/** How long each part took, in seconds, and on what kind of phone. Nothing else about who did it. */
const seconds = z.number().int().min(0).max(200_000).optional();
export const BoardTimesSchema = z.strictObject({
  session: BoardSessionIdSchema,
  ...{ photos: seconds, placing: seconds, throwing: seconds, looking: seconds, marking: seconds },
  phone: BoardPhoneSchema.optional(),
});
export type BoardTimes = z.output<typeof BoardTimesSchema>;

/** The turn of a place, and which picture of it: 0 is the empty board before it. Null for a photo. */
export function turnOfPlace(place: string): { turn: number; nth: number } | null {
  const [, turn, nth] = /^turn-(\d+)-(\d)$/.exec(place) ?? [];
  return turn === undefined ? null : { turn: Number(turn), nth: Number(nth) };
}
