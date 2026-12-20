import { z } from "zod";
import { GameCommandSchema, GameConfigSchema, MemberSchema, RoleSchema, SegmentSchema } from "./schemas";
import { GAME_ERROR_CODES } from "@knurl/rules";

/**
 * Server messages as protocol 0 defined them, copied from before protocol 1. Pages opened before an
 * update keep parsing with these until they reload, so the server's answers to them must pass here.
 */
const StoredDartSchemaV0 = z.object({
  segment: SegmentSchema,
  x: z.number().optional(),
  y: z.number().optional(),
  auto: z.boolean().optional(),
});

const GameSnapshotSchemaV0 = z.object({
  id: z.string(),
  config: GameConfigSchema,
  turns: z.array(z.array(StoredDartSchemaV0)),
  summary: z.object({
    turnIndex: z.number().int(),
    currentPlayer: z.number().int(),
    round: z.number().int(),
    turnClosed: z.boolean(),
    finished: z.boolean(),
    winner: z.number().int().nullable(),
    scores: z.array(z.number()),
    legsToWin: z.number().int(),
    leg: z.number().int(),
    legsWon: z.array(z.number().int()),
    legWinner: z.number().int().nullable(),
  }),
});

const ErrorCodeSchemaV0 = z.enum([
  "bad-message",
  "not-joined",
  "no-room",
  "forbidden",
  "no-game",
  "game-too-long",
  "rate-limited",
  ...GAME_ERROR_CODES,
]);

export const ServerMessageSchemaV0 = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("welcome"),
    protocol: z.literal(0),
    room: z.string(),
    clientId: z.string(),
    role: RoleSchema,
  }),
  z.object({ type: z.literal("members"), members: z.array(MemberSchema) }),
  z.object({
    type: z.literal("state"),
    seq: z.number().int(),
    game: GameSnapshotSchemaV0.nullable(),
    cause: z.object({ command: GameCommandSchema, by: MemberSchema }).optional(),
  }),
  z.object({ type: z.literal("error"), code: ErrorCodeSchemaV0, message: z.string(), id: z.string().optional() }),
]);
export type ServerMessageV0 = z.input<typeof ServerMessageSchemaV0>;
