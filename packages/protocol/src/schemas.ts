import {
  CHECKOUT_ROUNDS,
  GAME_ERROR_CODES,
  MAX_COMPUTER_AVERAGE,
  MAX_CHECKOUT_ROUNDS,
  MAX_BOARDS,
  MAX_LEGS,
  MAX_PLAYERS,
  MAX_START_SCORE,
  MAX_VISIT,
  MIN_COMPUTER_AVERAGE,
  MIN_PLAYERS,
  MIN_START_SCORE,
  PRACTICE_ROUNDS,
  SEGMENT_PATTERN,
  TURNS_121,
  type Segment,
} from "@knurl/rules";
import { z } from "zod";
import {
  CountAnswerSchema,
  CountKeySchema,
  CountNameSchema,
  CountNumberSchema,
  CountOfferSchema,
  CountSignalSchema,
} from "./counts";
import { VideoSignalSchema } from "./video";

/**
 * 2: a turn can be a visit entered as a total (the "visit" command). 3: practice games (clock, bobs27).
 * 4: checkout practice (checkout).
 */
export const PROTOCOL_VERSION = 4;

/**
 * WebSocket close codes the server uses. `outdated`: the client speaks another protocol version (reload). `matchOver`: this
 * was the room of a match between two homes, and it is closed for good.
 */
export const CLOSE_CODES = {
  ...{ helloTimeout: 4400, noRoom: 4404, matchOver: 4410 },
  ...{ outdated: 4426, roomFull: 4429 },
} as const;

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

/** A visit entered as its total (X01): what the rules engine stores for it. */
export const EnteredVisitSchema = z.object({
  total: z.number().int().min(0).max(MAX_VISIT),
  darts: z.number().int().min(1).max(3),
  bust: z.literal(true).optional(),
});

export const RoleSchema = z.enum(["scoreboard", "remote", "camera"]);
export type Role = z.infer<typeof RoleSchema>;

/** First to this many legs; 1 is a single leg. */
const LegsSchema = z.number().int().min(1).max(MAX_LEGS).default(1);

const PlayersSchema = z.array(z.string().trim().min(1).max(24)).min(MIN_PLAYERS).max(MAX_PLAYERS);

/** 1, or 2 for the home that joined. */
export const BoardSchema = z.number().int().min(1).max(MAX_BOARDS);
/** At which board each player throws. Only in the room of a match between two homes. */
const BoardsSchema = z.array(BoardSchema).min(MIN_PLAYERS).max(MAX_PLAYERS).optional();
/** The secret of one board in such a room: a device that has it is at that board. */
export const BoardKeySchema = z.string().regex(/^[\w-]{16,64}$/);

/** One of the players is the computer. A page from before this leaves it out, and shows a usual player. */
const ComputerSchema = z
  .object({
    player: z
      .number()
      .int()
      .min(0)
      .max(MAX_PLAYERS - 1),
    average: z.number().int().min(MIN_COMPUTER_AVERAGE).max(MAX_COMPUTER_AVERAGE),
  })
  .optional();

/**
 * Everybody throws one dart at the bull before the game, and whoever is closest starts. An older page or server leaves it
 * out, and then the first player starts.
 */
const BullChoiceSchema = z.literal(true).optional();

/**
 * The newer practice games. They are one kind, and `game` says which. A page that doesn't know one is told to reload when it
 * begins (see `games` in HelloSchema), so a new one needs no other protocol version.
 */
const practice = {
  kind: z.literal("practice"),
  players: PlayersSchema,
  boards: BoardsSchema,
  legs: z.number().int().min(1).max(1).default(1),
};
const DoublesDealSchema = z.object({
  doubles: z.array(SegmentSchema).length(PRACTICE_ROUNDS),
  weakest: z
    .array(z.object({ double: SegmentSchema, darts: z.number().int().min(0), hits: z.number().int().min(0) }))
    .max(PRACTICE_ROUNDS),
});
const PracticeConfigSchema = z.discriminatedUnion("game", [
  z.object({
    ...practice,
    game: z.literal("checkouts"),
    range: z.enum(["low", "mid", "high", "all"]).default("low"),
    turns: z.number().int().min(1).max(TURNS_121).default(1),
    rounds: z.number().int().min(1).max(MAX_CHECKOUT_ROUNDS).default(CHECKOUT_ROUNDS),
    seed: z.number().int().min(0).max(0xffffffff),
  }),
  z.object({ ...practice, game: z.enum(["121", "high-score", "halve-it", "shanghai"]) }),
  // The server fills in `deals` when the game begins, also when a client sends them.
  z.object({ ...practice, game: z.literal("doubles"), deals: z.array(DoublesDealSchema).max(MAX_PLAYERS).optional() }),
]);

export const GameConfigSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("x01"),
    players: PlayersSchema,
    boards: BoardsSchema,
    startScore: z.number().int().min(MIN_START_SCORE).max(MAX_START_SCORE),
    inMode: z.enum(["straight", "double"]).default("straight"),
    outMode: z.enum(["double", "master", "straight"]).default("double"),
    legs: LegsSchema,
    computer: ComputerSchema,
    bull: BullChoiceSchema,
  }),
  z.object({
    kind: z.literal("cricket"),
    players: PlayersSchema,
    boards: BoardsSchema,
    mode: z.enum(["standard", "cutthroat"]).default("standard"),
    legs: LegsSchema,
    computer: ComputerSchema,
    bull: BullChoiceSchema,
  }),
  z.object({
    kind: z.literal("clock"),
    players: PlayersSchema,
    boards: BoardsSchema,
    mode: z.enum(["any", "doubles", "trebles"]).default("any"),
    legs: LegsSchema,
  }),
  // Always a single leg.
  z.object({
    kind: z.literal("bobs27"),
    players: PlayersSchema,
    boards: BoardsSchema,
    legs: z.number().int().min(1).max(1).default(1),
  }),
  // Always a single leg. The seed deals the finishes (checkoutTargets in @knurl/rules).
  z.object({
    kind: z.literal("checkout"),
    players: PlayersSchema,
    boards: BoardsSchema,
    range: z.enum(["low", "mid", "high"]).default("low"),
    rounds: z.number().int().min(1).max(MAX_CHECKOUT_ROUNDS).default(CHECKOUT_ROUNDS),
    seed: z.number().int().min(0).max(0xffffffff),
    legs: z.number().int().min(1).max(1).default(1),
  }),
  PracticeConfigSchema,
]);

/** Optional request id; the server echoes it in an error caused by the message. */
const id = { id: z.string().max(64).optional() };

export const RoomCodeSchema = z
  .string()
  .regex(/^[A-Za-z0-9]{4,12}$/)
  .transform((s) => s.toUpperCase());

/** A client's id for one command, the same every time it is sent, so the server applies it at most once. */
const OpSchema = z.string().min(1).max(64);

/** Where a command was meant to go: the game, and the turn and darts in it when it was made. */
const ExpectSchema = z.object({
  game: z.string().max(64),
  turn: z.number().int().min(0),
  darts: z.number().int().min(0).max(3),
  /** The op of the command this one was queued after; refused unless that one was applied. */
  after: OpSchema.optional(),
});

/** Throws, visits and takeouts may carry an op and the position they expect (see "Queued commands" in docs/protocol.md). */
const queued = { op: OpSchema.optional(), expect: ExpectSchema.optional() };

/**
 * Which camera saw it, and in which of its visits, so the server can count a dart once when several cameras
 * watch the same board. `id` is random and new each time the camera starts looking from scratch, not at a
 * reconnect; the server never passes it on. `visit` goes up by one after each takeout it sees. `dart`, on a
 * throw: which dart of that visit in this game it is for this camera, 1 for the first. `seq`: the last state it
 * had received when it saw this, so the server knows what people did since. On a dart tapped on the camera's own
 * screen, `view` says which camera that is.
 */
const ViewSchema = z.object({
  id: z.string().min(1).max(64),
  visit: z.number().int().min(0),
  dart: z.number().int().min(1).optional(),
  seq: z.number().int().min(0).optional(),
  over: z.boolean().optional(),
});

export const HelloSchema = z.object({
  type: z.literal("hello"),
  ...id,
  protocol: z.literal(PROTOCOL_VERSION),
  room: RoomCodeSchema,
  role: RoleSchema,
  name: z.string().trim().max(40).optional(),
  /** Of the board where this device is, in the room of a match between two homes. `welcome` says which one that is. */
  key: BoardKeySchema.optional(),
  /** This page goes to another room when a `match` says so. Only then it gets a key for that room. */
  moves: z.boolean().optional(),
  /**
   * The games that this page can show, by name (GAME_NAMES in @knurl/rules). When another one begins, or is on already, a
   * page of Knurl itself (one with `moves`) is closed with `outdated`. Without it that page only knows the games from before
   * this. A detector needn't say it: in every game it sends the same.
   */
  games: z.array(z.string().max(40)).max(64).optional(),
  /**
   * Ops this client sent without seeing them applied; the join state says which were. Only the last 64
   * are checked (older ones are acked when sent again), and a longer list is trimmed, not refused, so a
   * phone with a long queue can always rejoin.
   */
  pending: z
    .array(OpSchema)
    .transform((ops) => ops.slice(-64))
    .optional(),
});

/** `follows`: the game on the screen of who starts this one, or null without one. Refused when that is another one by now. */
export const StartGameSchema = z.object({
  type: z.literal("game.start"),
  ...id,
  config: GameConfigSchema,
  follows: z.string().max(64).nullable().optional(),
});
/** `follows`: the game that it ends. Refused when that is another one by now. */
export const AbandonGameSchema = z.object({
  type: z.literal("game.abandon"),
  ...id,
  follows: z.string().max(64).nullable().optional(),
});
export const ThrowSchema = z.object({
  type: z.literal("throw"),
  ...id,
  dart: DartSchema,
  /** "manual" for taps, otherwise the id of the detector that saw the dart. */
  source: z.string().min(1).max(40).default("manual"),
  view: ViewSchema.optional(),
  ...queued,
});
/** The current player's whole visit as a total, in a turn with no darts yet (X01). */
export const VisitSchema = z.object({ type: z.literal("visit"), ...id, visit: EnteredVisitSchema, ...queued });
export const TakeoutSchema = z.object({
  type: z.literal("takeout"),
  ...id,
  /** "manual": a person tapped it, also on a camera's own screen. */
  source: z.string().min(1).max(40).optional(),
  view: ViewSchema.optional(),
  ...queued,
});
/** Which dart of the score somebody means. */
const inScore = {
  turn: z.number().int().min(0),
  index: z.number().int().min(0).max(2),
  /**
   * The game, and the darts of that turn as this page showed them. When the turn no longer begins with these, it is another
   * dart by now, and nothing changes. More darts after them don't matter.
   */
  was: z.object({ game: z.string().max(64), darts: z.array(SegmentSchema).min(1).max(3) }).optional(),
  /** "manual": a person did it. A camera's page has to say so. */
  source: z.string().min(1).max(40).optional(),
  /** Not when it takes away darts that were thrown after it: nobody was asked. */
  takesNone: z.literal(true).optional(),
  /** People were asked, about so many darts that were thrown after it. Not when it takes away another number. */
  takes: z.number().int().min(1).optional(),
};
export const CorrectSchema = z.object({
  type: z.literal("correct"),
  ...id,
  ...inScore,
  dart: DartSchema,
});
/** Takes out something that was never a dart. */
export const RemoveSchema = z.object({ type: z.literal("remove"), ...id, ...inScore });
/**
 * `seen`: how far the game was on the screen of who pressed it. When a person or a camera did something since, it would take
 * that back, so it is refused.
 */
export const UndoSchema = z.object({
  type: z.literal("undo"),
  ...id,
  seen: z
    .object({ game: z.string().max(64), turn: z.number().int().min(0), darts: z.number().int().min(0).max(3) })
    .optional(),
});

/**
 * What a `state` can say that changed the game. Never add one: pages that are open drop a message with a value they don't
 * know, and would miss that change.
 */
export const CauseSchema = z.discriminatedUnion("type", [
  StartGameSchema,
  AbandonGameSchema,
  ThrowSchema,
  VisitSchema,
  TakeoutSchema,
  CorrectSchema,
  UndoSchema,
]);
export type Cause = z.output<typeof CauseSchema>;
/**
 * Whether a person changed the score, and not a camera. A camera's own report becomes a `correct` when it changes a dart.
 * One that a person did on a camera's page says so: a camera can't send another.
 */
export function isByPerson({ command: c, by }: { command: Cause; by: { role: Role } }): boolean {
  if (c.type === "throw") return c.source === "manual";
  if (c.type === "correct") return by.role !== "camera" || c.source === "manual";
  return c.type === "visit" || c.type === "undo";
}

export const GameCommandSchema = z.discriminatedUnion("type", [...CauseSchema.options, RemoveSchema]);

/** Asks the server for a pong, so a client notices a dead connection quickly. Allowed before hello too. */
export const PingSchema = z.object({ type: z.literal("ping") });

/** What a camera that scores by itself can see. */
export const CameraStatusSchema = z.enum(["starting", "watching", "no-board", "error"]);
export type CameraStatus = z.infer<typeof CameraStatusSchema>;

/**
 * A camera says whether it can see the board: when that changes, and every 3 seconds. After 8 seconds without
 * one it no longer counts as watching. "off": it stopped scoring by itself. `view` is the id it sends with
 * its darts. `pictures`: it also saves training pictures, which the others in the room should know. `doubtsDartsOut`: it no
 * longer sees the darts that it counted, and doesn't know whether they are out. `asksDartsOut`: for a
 * few seconds now it hasn't known whether the darts are out. When no other camera sees them either, people are asked to
 * press Darts out or Next. `seq`: with that, the last `state` it had when it began to ask, so that a question that comes
 * late isn't taken for one about a later turn. `video`: someone turned on "Show on the TV" on this phone. The phone that
 * began to say so last is the one that shows it. `doubtsTwenty`: it isn't sure which number is the 20, so it doesn't
 * count, and somebody has to look at the phone. `leavesTurn`: the turn in which it counts nothing more, because it wasn't
 * looking, or not well enough, while darts may have come out: people finish that one. `missesDart`: the turn in which it
 * left out a new dart, because it doesn't know whose that is: people compare the board with the score. `asksEmpty`: for a
 * while now it has seen something in the board that should be out, perhaps a dart that isn't there. Until it is out, or a
 * person says that it is, the camera counts nothing, or not all darts. `measuresBull`: this page also sends its darts while
 * people throw for the bull. Without it nobody waits for them.
 */
export const CameraStatusMessageSchema = z.object({
  type: z.literal("camera.status"),
  ...id,
  status: z.enum([...CameraStatusSchema.options, "off"]),
  view: z.string().min(1).max(64).optional(),
  pictures: z.boolean().optional(),
  doubtsDartsOut: z.boolean().optional(),
  asksDartsOut: z.boolean().optional(),
  seq: z.number().int().nonnegative().optional(),
  video: z.boolean().optional(),
  doubtsTwenty: z.boolean().optional(),
  leavesTurn: z.number().int().nonnegative().optional(),
  missesDart: z.number().int().nonnegative().optional(),
  asksEmpty: z.boolean().optional(),
  measuresBull: z.boolean().optional(),
});

/**
 * What a person says while people throw for the bull. `bull` and `round`: the ones on the screen, so that a late tap says
 * nothing about another round. `starts`: this `player` was closest. `again`: the ones that it asks about throw again.
 * `skip`: the first in the list starts. `now`: the game begins without waiting any longer. `setup`: back to the setup, with
 * the same names and settings.
 */
export const BullMessageSchema = z.object({
  type: z.literal("bull"),
  ...id,
  bull: z.string().max(64),
  round: z.number().int().min(0),
  does: z.enum(["starts", "again", "skip", "now", "setup"]),
  player: z
    .number()
    .int()
    .min(0)
    .max(MAX_PLAYERS - 1)
    .optional(),
});

/**
 * From the phone whose camera is on the TV to a screen, or back, to connect them. Passed on to that one device, and kept
 * nowhere. There is no answer: what can't be passed on is dropped.
 */
export const VideoSignalMessageSchema = z.object({
  type: z.literal("video.signal"),
  ...id,
  to: z.string().min(1).max(64),
  data: VideoSignalSchema,
});

/** A screen on a computer says whether it can look at a phone's pictures, or offers to. See CountOfferSchema. */
export const CountOfferMessageSchema = z.object({ type: z.literal("count.offer"), ...id, ...CountOfferSchema.shape });
/** A camera phone says yes or no to that computer. */
export const CountAnswerMessageSchema = z.object({
  type: z.literal("count.answer"),
  ...id,
  ...CountAnswerSchema.shape,
});
/** Between a phone and the computer that it said yes to, to connect them. As with `video.signal`, there is no answer. */
export const CountSignalMessageSchema = z.object({
  type: z.literal("count.signal"),
  ...id,
  to: z.string().min(1).max(64),
  data: CountSignalSchema,
});

/**
 * In the room of a match between two homes, a device without a board asks to be at one. Null: not any more. Somebody there
 * has to say yes, and then it gets a `match` with a key.
 */
export const BoardAskSchema = z.object({ type: z.literal("board.ask"), ...id, board: BoardSchema.nullable() });
/** The answer to `asks` of another device. The server checks who may give it. */
export const BoardAnswerSchema = z.object({
  type: z.literal("board.answer"),
  ...id,
  to: z.string().min(1).max(64),
  board: BoardSchema,
  yes: z.boolean(),
});

/** About the `guest` in `members`: it is ours, which only board 2 can say, or take it out again. `guest`: its id. */
export const BoardGuestSchema = z.object({
  type: z.literal("board.guest"),
  ...id,
  guest: z.string().min(1).max(64),
  ours: z.boolean(),
});

export const ClientMessageSchema = z.discriminatedUnion("type", [
  HelloSchema,
  PingSchema,
  CameraStatusMessageSchema,
  VideoSignalMessageSchema,
  CountOfferMessageSchema,
  CountAnswerMessageSchema,
  CountSignalMessageSchema,
  BoardAskSchema,
  BoardAnswerSchema,
  BoardGuestSchema,
  BullMessageSchema,
  ...GameCommandSchema.options,
]);

export type ClientMessage = z.output<typeof ClientMessageSchema>;
export type ClientMessageInput = z.input<typeof ClientMessageSchema>;
export type GameCommand = z.output<typeof GameCommandSchema>;
export type GameCommandInput = z.input<typeof GameCommandSchema>;

/** Which game commands each role may send. Hello is always allowed. */
export const ROLE_COMMANDS: Record<Role, readonly GameCommand["type"][]> = {
  scoreboard: ["game.start", "game.abandon", "throw", "visit", "takeout", "correct", "remove", "undo"],
  remote: ["game.start", "game.abandon", "throw", "visit", "takeout", "correct", "remove", "undo"],
  // The last two only with `source: "manual"`: a person did it on that phone.
  camera: ["throw", "takeout", "correct", "remove"],
};

const StoredDartSchema = z.object({
  segment: SegmentSchema,
  x: z.number().optional(),
  y: z.number().optional(),
  auto: z.boolean().optional(),
});

/** A turn in a log: its darts, or a visit entered as a total. */
const StoredTurnSchema = z.union([z.array(StoredDartSchema), EnteredVisitSchema]);

const TurnSummarySchema = z.object({
  turn: z.number().int(),
  player: z.number().int(),
  leg: z.number().int(),
  darts: z.array(
    StoredDartSchema.extend({
      points: z.number(),
      marks: z.number(),
      remainingBefore: z.number().optional(),
    }),
  ),
  entered: EnteredVisitSchema.optional(),
  scored: z.number(),
  bust: z.boolean(),
  win: z.boolean(),
  legWinner: z.number().int().nullable(),
  closed: z.boolean(),
});

const PlayerTotalsSchema = z.object({
  darts: z.number(),
  scored: z.number(),
  first9Darts: z.number(),
  first9Scored: z.number(),
  bestTurn: z.number(),
  bestTurnMarks: z.number(),
  tons: z.number(),
  maxes: z.number(),
  checkoutAttempts: z.number(),
  checkouts: z.number(),
  marks: z.number(),
});

/**
 * A game as sent to clients: only the current leg's turns, with what is needed from earlier legs, so its
 * size does not grow with the length of a match. windowState(fromSnapshot(s)) gives the full game state.
 */
export const GameSnapshotSchema = z.object({
  id: z.string(),
  config: GameConfigSchema,
  /** Global index of turns[0], the first turn of the current leg. */
  firstTurn: z.number().int().min(0),
  /** The turns of the current leg (darts, or an entered visit); the last turn is the current one. */
  turns: z.array(StoredTurnSchema),
  /** The legs before the current one, in order: who won each, and in how many turns. */
  legs: z.array(z.object({ winner: z.number().int(), turns: z.number().int() })),
  /** The turn before firstTurn (the end of the previous leg), for "last visit" and corrections. */
  previous: TurnSummarySchema.nullable(),
  /** Each player's totals over the legs before the current one, for match stats. */
  earlier: z.array(PlayerTotalsSchema),
  summary: z.object({
    turnIndex: z.number().int(),
    currentPlayer: z.number().int(),
    round: z.number().int(),
    turnClosed: z.boolean(),
    finished: z.boolean(),
    winner: z.number().int().nullable(),
    /**
     * In the current leg, per player. X01: remaining. Cricket: points. Around the Clock: targets done
     * (21 at the end). Bob's 27: the score. Checkout practice: checkouts made.
     */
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

/**
 * People throw for the bull: one dart each, and whoever is closest starts the game of `config`. There is no game meanwhile.
 * Players are places in `config.players`.
 */
export const BullSchema = z.object({
  /** In the place of a game's id in `expect`, for what a camera sees. The `round` is the turn there. */
  id: z.string(),
  config: GameConfigSchema,
  round: z.number().int().min(0),
  /** Who throw in this round, in order. */
  throwers: z.array(z.number().int()),
  /** Per player, how far their last dart was from the middle, in mm. Null: not measured. */
  distances: z.array(z.number().nullable()),
  /** A camera measures this round. Otherwise people have to say who was closest. */
  measures: z.boolean(),
  /** Who throws now, as far as the cameras know. */
  up: z.number().int().optional(),
  /** They throw again once the darts are out: they were in the bull, almost equally close, or nobody hit the board. */
  clears: z.enum(["bull", "close", "missed"]).optional(),
  /** These are almost equally close, so people have to say it, or let them throw again. */
  asks: z.array(z.number().int()).optional(),
  /** Who starts. The game begins by itself in a moment. */
  starts: z.number().int().optional(),
  /** With `starts`: a camera decided that, so the game waits until the darts are out. */
  measured: z.boolean().optional(),
});
export type Bull = z.output<typeof BullSchema>;

export const MemberSchema = z.object({
  clientId: z.string(),
  role: RoleSchema,
  name: z.string().optional(),
  /** Where it is, in the room of a match between two homes. Without one it only watches there. */
  board: BoardSchema.optional(),
  /**
   * It asks to be at this board, and somebody at board `from` has to say yes: the same one, or for board 2 the other one
   * when nobody has been there for 2 minutes. Without `from` nobody can say it now. Only that device itself and those who
   * can answer see this.
   */
  asks: z.object({ board: BoardSchema, from: BoardSchema.optional() }).optional(),
  /**
   * Board `by` said no, for the third time when `times` is 3: then it can't ask any more in this match. `wait`: in so many
   * ms it can, when this was sent. `out`: it was at a board, and board `by` took it out. Only for that device.
   */
  denied: z
    .object({
      by: BoardSchema,
      times: z.number().int().positive(),
      wait: z.number().int().nonnegative(),
      out: z.literal(true).optional(),
    })
    .optional(),
  /**
   * Board 1 let it in at board 2, and nobody there has said that it is theirs. Until then it only throws: it can't start or
   * end a game, answer a question or stop the match. Only for that device.
   */
  guest: z.literal(true).optional(),
  /** For a camera that scores by itself and says what it sees (`camera.status`). */
  camera: z
    .object({
      status: CameraStatusSchema,
      pictures: z.boolean().optional(),
      asksDartsOut: z.boolean().optional(),
      /** Its picture is the one for the TV. One camera in a room at most. */
      video: z.boolean().optional(),
      /** It isn't sure which number is the 20, so it doesn't count. */
      doubtsTwenty: z.boolean().optional(),
      /** The turn that it leaves to people: it counts nothing in it, and doesn't end it. */
      leavesTurn: z.number().int().optional(),
      /** The turn in which it saw a new dart that it doesn't count: people compare the board with the score. */
      missesDart: z.number().int().optional(),
      /** It keeps seeing something in the board that should be out, so it doesn't count, or not every dart. */
      asksEmpty: z.boolean().optional(),
    })
    .optional(),
  /**
   * For a screen on a computer that can look at the pictures of a camera phone. `number` and `name`: somebody there offers
   * that. People compare the number, and a phone says yes to the name.
   */
  counts: z.object({ number: CountNumberSchema.optional(), name: CountNameSchema.optional() }).optional(),
  /** For a camera phone: what was said there last about such a computer. */
  countedBy: CountAnswerSchema.optional(),
});
export type Member = z.infer<typeof MemberSchema>;

export const ErrorCodeSchema = z.enum([
  "bad-message",
  "not-joined",
  "no-room",
  "forbidden",
  "no-game",
  "game-too-long",
  "rate-limited",
  "game-moved",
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
    /** This server passes on what a phone and a screen need to show the camera on the TV. */
    video: z.boolean().optional(),
    /** A computer can look at the pictures of a camera phone here: this server passes on what the two need for it. */
    counts: z.boolean().optional(),
    /** This server has matches between two homes. */
    twoHomes: z.object({}).optional(),
    /**
     * Only for a camera: this server lets its page ask whether the phone's pictures may train the camera model. `room`:
     * whether there is room for more of them. `ai`: the AI services that look at them too. The question names those.
     */
    asksPictures: z.object({ room: z.boolean(), ai: z.string().optional() }).optional(),
    /** The board of the `key` in the hello. A page that sent one and doesn't get this may not score: nobody knows for whom. */
    board: BoardSchema.optional(),
  }),
  /**
   * `testEvening`: people score by hand here, and what a camera sees doesn't count. `boards`: this is the room of a match
   * between two homes, and these are its boards.
   */
  z.object({
    type: z.literal("members"),
    members: z.array(MemberSchema),
    testEvening: z.boolean().optional(),
    boards: z.array(z.object({ board: BoardSchema, name: z.string() })).optional(),
    /**
     * The device that board 1 let in at board 2 while nobody was there, and that nobody there has answered for. For the
     * remotes and screens at both boards: each can take it out. As long as it is there, board 1 can't let in another one.
     */
    guest: z.object({ id: z.string(), role: RoleSchema, connected: z.boolean() }).optional(),
    /**
     * Only in the own room of the first home, while it plays there and its match waits. `name`: of the other home's board,
     * once somebody has joined. `connected`: a device of that home is in the room of the match now.
     */
    waiting: z.object({ name: z.string().optional(), connected: z.boolean() }).optional(),
  }),
  z.object({
    type: z.literal("state"),
    /** Increases with every change in the room. */
    seq: z.number().int(),
    game: GameSnapshotSchema.nullable(),
    /**
     * The command that produced this state, and who sent it; absent on join. `noDart`: somebody took this one out of the turn
     * that is on, because it was never a dart. The command is an "undo" then.
     */
    cause: z.object({ command: CauseSchema, by: MemberSchema, noDart: DartSchema.optional() }).optional(),
    /**
     * The turn with three darts in which the cameras saw a fourth: one of the three is probably wrong. Absent once a
     * person has changed that turn, and from the first dart of the next turn on.
     */
    fourthDart: z.number().int().nonnegative().optional(),
    /**
     * The same in a match between two homes, where both can have such a turn, so `fourthDart` isn't there: the turn that is
     * on, or the last one of the home that isn't up. `dart`: the one too many. Until a person has changed that turn, or
     * the next one there begins.
     */
    fourthDarts: z.array(z.object({ turn: z.number().int().nonnegative(), dart: DartSchema })).optional(),
    /** The turn, always the current one, of which a camera asks whether its darts are out: it won't end by itself. */
    dartsOut: z.number().int().nonnegative().optional(),
    /** The turn, always the current one, that the computer hasn't begun: a camera still sees the darts of the turn before. */
    waitsForDarts: z.number().int().nonnegative().optional(),
    /**
     * The turn, always the current one, that is full and doesn't go over by itself: an undo brought it back. In a match
     * between two homes, with the other board up next.
     */
    waitsForNext: z.number().int().nonnegative().optional(),
    /**
     * What came in for a turn that hasn't begun, in a match between two homes: it counts when that turn begins. `darts`: so
     * many, and `complete`: with the Next, or a total. Never of the turn that is on.
     */
    held: z
      .object({
        turn: z.number().int().nonnegative(),
        darts: z.number().int().nonnegative(),
        complete: z.boolean().optional(),
      })
      .optional(),
    /** The boards where a camera still sees the darts of a turn that is over, in a match between two homes. */
    dartsLeft: z.array(BoardSchema).optional(),
    /** Only without a `game`. A page that doesn't know this shows that there is none. */
    bull: BullSchema.optional(),
    /** Only without a `game`: somebody went back from the throw for the bull to the setup, which begins with this. */
    setup: GameConfigSchema.optional(),
    /** On join only: which of the ops in the hello's `pending` were already applied. */
    applied: z.array(OpSchema).optional(),
  }),
  /** From another device in the room to this one: see VideoSignalMessageSchema. */
  z.object({ type: z.literal("video.signal"), from: z.string().min(1).max(64), data: VideoSignalSchema }),
  /** To a screen that offers to look at a phone's pictures: who it is now. It keeps the `key` for the next time. */
  z.object({
    type: z.literal("count.offered"),
    number: CountNumberSchema,
    name: CountNameSchema,
    key: CountKeySchema,
  }),
  /**
   * To a phone and the computer that it said yes to, each time that one of them is new: a key that only these two have. With
   * that they know each other once they are connected. `name`: of the computer. `with`: the other one.
   */
  z.object({
    type: z.literal("count.pair"),
    with: z.string().min(1).max(64),
    name: CountNameSchema,
    key: CountKeySchema,
  }),
  z.object({ type: z.literal("count.signal"), from: z.string().min(1).max(64), data: CountSignalSchema }),
  /** The answer to a ping. */
  z.object({ type: z.literal("pong") }),
  /**
   * This home plays a match with another one: go on in that room, with this key. Without `room`: this home plays in its own
   * room again, so go back there. The server doesn't say which one that is, only a device that came from there knows.
   */
  z.object({ type: z.literal("match"), room: RoomCodeSchema.optional(), key: BoardKeySchema.optional() }),
  /** Board `by` took out the `guest`. For the remotes and screens at the other board, and for who did it. */
  z.object({ type: z.literal("board.out"), role: RoleSchema, by: BoardSchema.optional() }),
  /**
   * The answer to a `board.guest` that changed nothing, because somebody had answered already. `theirs`: that it belongs to
   * the other home, so it stays.
   */
  z.object({ type: z.literal("board.kept"), theirs: z.boolean() }),
  /**
   * The server is done with this op, and the game didn't change: it was already applied, or it is a camera's
   * report with a `result`. merged: that dart is already counted. held: not counted, unless another camera
   * reports it too. late: its visit is over. A takeout that waits for another camera has no `result`. Never add
   * one here: pages that are open drop a message with a value they don't know, and keep waiting for the answer.
   */
  z.object({ type: z.literal("ack"), op: OpSchema, result: z.enum(["merged", "held", "late"]).optional() }),
  z.object({ type: z.literal("error"), code: ErrorCodeSchema, message: z.string(), id: z.string().optional() }),
]);

export type ServerMessage = z.output<typeof ServerMessageSchema>;
