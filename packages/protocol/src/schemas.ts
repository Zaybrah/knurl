import {
  GAME_ERROR_CODES,
  MAX_LEGS,
  MAX_PLAYERS,
  MAX_START_SCORE,
  MIN_PLAYERS,
  MIN_START_SCORE,
  SEGMENT_PATTERN,
  type Segment,
} from "@knurl/rules";
import { z } from "zod";

export const PROTOCOL_VERSION = 0;

/** WebSocket close codes the server uses. */
export const CLOSE_CODES = { helloTimeout: 4400, noRoom: 4404, roomFull: 4429 } as const;

export const SegmentSchema = z
  .string()
  .regex(SEGMENT_PATTERN, "Segment must be S1-S20, D1-D20, T1-T20, SB, DB or MISS")
  .transform((s) => s as Segment);

/** A dart as reported by a scorer. x/y are board millimetres (bull at origin, x right, y down). */
export const DartSchema = z
  .object({
    segment: SegmentSchema,
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    /** Detector confidence, 0..1. */
    confidence: z.number().min(0).max(1).optional(),
  })
  .refine((d) => (d.x === undefined) === (d.y === undefined), {
    message: "x and y must be given together",
    path: ["x"],
  });

export const RoleSchema = z.enum(["scoreboard", "remote", "camera"]);
export type Role = z.infer<typeof RoleSchema>;

/** First to this many legs; 1 is a single leg. */
const LegsSchema = z.number().int().min(1).max(MAX_LEGS).default(1);

const PlayersSchema = z.array(z.string().trim().min(1).max(24)).min(MIN_PLAYERS).max(MAX_PLAYERS);

export const GameConfigSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("x01"),
    players: PlayersSchema,
    startScore: z.number().int().min(MIN_START_SCORE).max(MAX_START_SCORE),
    inMode: z.enum(["straight", "double"]).default("straight"),
    outMode: z.enum(["double", "master", "straight"]).default("double"),
    legs: LegsSchema,
  }),
  z.object({
    kind: z.literal("cricket"),
    players: PlayersSchema,
    mode: z.enum(["standard", "cutthroat"]).default("standard"),
    legs: LegsSchema,
  }),
]);

/** Optional request id; the server echoes it in an error caused by the message. */
const id = { id: z.string().max(64).optional() };

export const RoomCodeSchema = z
  .string()
  .regex(/^[A-Za-z0-9]{4,12}$/)
  .transform((s) => s.toUpperCase());

export const HelloSchema = z.object({
  type: z.literal("hello"),
  ...id,
  protocol: z.literal(PROTOCOL_VERSION),
  room: RoomCodeSchema,
  role: RoleSchema,
  name: z.string().trim().max(40).optional(),
});

export const StartGameSchema = z.object({ type: z.literal("game.start"), ...id, config: GameConfigSchema });
export const AbandonGameSchema = z.object({ type: z.literal("game.abandon"), ...id });
export const ThrowSchema = z.object({
  type: z.literal("throw"),
  ...id,
  dart: DartSchema,
  /** "manual" for taps, otherwise the id of the detector that saw the dart. */
  source: z.string().min(1).max(40).default("manual"),
});
export const TakeoutSchema = z.object({ type: z.literal("takeout"), ...id });
export const CorrectSchema = z.object({
  type: z.literal("correct"),
  ...id,
  turn: z.number().int().min(0),
  index: z.number().int().min(0).max(2),
  dart: DartSchema,
});
export const UndoSchema = z.object({ type: z.literal("undo"), ...id });

export const GameCommandSchema = z.discriminatedUnion("type", [
  StartGameSchema,
  AbandonGameSchema,
  ThrowSchema,
  TakeoutSchema,
  CorrectSchema,
  UndoSchema,
]);

export const ClientMessageSchema = z.discriminatedUnion("type", [HelloSchema, ...GameCommandSchema.options]);

export type ClientMessage = z.output<typeof ClientMessageSchema>;
export type ClientMessageInput = z.input<typeof ClientMessageSchema>;
export type GameCommand = z.output<typeof GameCommandSchema>;
export type GameCommandInput = z.input<typeof GameCommandSchema>;

/** Which game commands each role may send. Hello is always allowed. */
export const ROLE_COMMANDS: Record<Role, readonly GameCommand["type"][]> = {
  scoreboard: ["game.start", "game.abandon", "throw", "takeout", "correct", "undo"],
  remote: ["game.start", "game.abandon", "throw", "takeout", "correct", "undo"],
  camera: ["throw", "takeout"],
};

const StoredDartSchema = z.object({
  segment: SegmentSchema,
  x: z.number().optional(),
  y: z.number().optional(),
  auto: z.boolean().optional(),
});

export const GameSnapshotSchema = z.object({
  id: z.string(),
  config: GameConfigSchema,
  turns: z.array(z.array(StoredDartSchema)),
  summary: z.object({
    turnIndex: z.number().int(),
    currentPlayer: z.number().int(),
    round: z.number().int(),
    turnClosed: z.boolean(),
    finished: z.boolean(),
    winner: z.number().int().nullable(),
    /** X01: remaining per player. Cricket: points per player. In the current leg. */
    scores: z.array(z.number()),
    /** First to this many legs; the current leg (0-based); legs won per player. */
    legsToWin: z.number().int(),
    leg: z.number().int(),
    legsWon: z.array(z.number().int()),
    /** Who won the leg in the current turn, if it just ended. */
    legWinner: z.number().int().nullable(),
  }),
});
export type GameSnapshot = z.output<typeof GameSnapshotSchema>;

export const MemberSchema = z.object({ clientId: z.string(), role: RoleSchema, name: z.string().optional() });
export type Member = z.infer<typeof MemberSchema>;

export const ErrorCodeSchema = z.enum([
  "bad-message",
  "not-joined",
  "no-room",
  "forbidden",
  "no-game",
  "game-too-long",
  "rate-limited",
  ...GAME_ERROR_CODES,
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ServerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("welcome"),
    protocol: z.literal(PROTOCOL_VERSION),
    room: z.string(),
    clientId: z.string(),
    role: RoleSchema,
  }),
  z.object({ type: z.literal("members"), members: z.array(MemberSchema) }),
  z.object({
    type: z.literal("state"),
    /** Increases with every change in the room. */
    seq: z.number().int(),
    game: GameSnapshotSchema.nullable(),
    /** The command that produced this state, and who sent it; absent on join. */
    cause: z.object({ command: GameCommandSchema, by: MemberSchema }).optional(),
  }),
  z.object({ type: z.literal("error"), code: ErrorCodeSchema, message: z.string(), id: z.string().optional() }),
]);

export type ServerMessage = z.output<typeof ServerMessageSchema>;
