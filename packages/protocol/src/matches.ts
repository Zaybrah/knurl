import { z } from "zod";
import { BoardKeySchema, RoomCodeSchema } from "./schemas";

/** What a page sends to `/api/matches`, about a match between two homes. Always in the body: an address ends up in logs. */

export const MAX_BOARD_NAME = 20;
const BoardNameSchema = z.string().trim().min(1).max(MAX_BOARD_NAME);
const link = BoardKeySchema;

/**
 * The first home makes a match, or a new link for one that nobody has joined. `home`: its own room. `stays`: with a new link
 * its devices don't go anywhere.
 */
export const MakeMatchSchema = z.object({ home: RoomCodeSchema, name: BoardNameSchema, stays: z.boolean().optional() });
/** Whoever has the link looks at what it is for. */
export const LookAtMatchSchema = z.object({ room: RoomCodeSchema, link });
/** `leaves`: a match that this home made itself and that nobody has joined. It closes. */
export const JoinMatchSchema = z.object({
  room: RoomCodeSchema,
  link,
  name: BoardNameSchema,
  leaves: z.object({ room: RoomCodeSchema, key: BoardKeySchema }).optional(),
});
/** A device at a board: the first home plays in its own room meanwhile, or either one stops the match. */
export const AtBoardSchema = z.object({ room: RoomCodeSchema, key: BoardKeySchema });
/** Either home takes out the device that the first one let in. `guest`: its id. */
export const TakeOutSchema = AtBoardSchema.extend({ guest: z.string().min(1).max(64) });
/** The first home asks which match it has, or goes there again. */
export const OwnMatchSchema = z.object({ home: RoomCodeSchema });
