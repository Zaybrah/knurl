import { randomBytes } from "node:crypto";
import {
  CLOSE_CODES,
  PROTOCOL_VERSION,
  type Bull,
  type Cause,
  isByPerson,
  ROLE_COMMANDS,
  isFromCamera,
  isFromPhone,
  RoleSchema,
  fromSnapshot,
  helloProtocol,
  isOtherProtocolHello,
  parseClientMessage,
  toSnapshot,
  type ClientMessage,
  type ErrorCode,
  type GameCommand,
  type Member,
  type ServerMessage,
  type ServerMessageV0,
  type Role,
} from "@knurl/protocol";
import {
  GameError,
  MAX_TURNS_PER_GAME,
  maxTurnsPerLeg,
  boardOf,
  bullAgain,
  bullAsks,
  bullByHand,
  bullDistances,
  bullIsClear,
  bullStarts,
  bullStopped,
  canMeasure,
  computerStep,
  correctDart,
  removeDart,
  dartsIn,
  dartsLostBy,
  dealDoubles,
  decideBull,
  gameAfterBull,
  gameName,
  enterVisit,
  gameState,
  isComputer,
  newBull,
  newGame,
  roundPosition,
  takeout,
  throwDart,
  undo,
  type BullLog,
  type Dart,
  type DoubleRecords,
  type GameConfig,
  type GameLog,
  type GameState,
  type Turn,
} from "@knurl/rules";
import { BullCameras } from "./cameras/bull-cameras";
import { CameraVisits, STATUS_STALE_MS, throwsAt, type Question } from "./cameras/camera-visits";
import type { Change } from "./cameras/visit-merge";
import type { JoinGate } from "./join-limit";
import { AskLimit, MAX_NOES, type Denied } from "./ask-limit";
import { CountNumbers, countName, newCountKey } from "./count-numbers";
import { keyId, type Guest } from "./matches";
import { MinuteLimit } from "./minute-limit";
import type { Store } from "./store";

export interface Connection {
  /** Protocol 0 messages only go to pages from before protocol 1 (see legacyHello). */
  send(message: ServerMessage | ServerMessageV0): void;
  close(code: number, reason: string): void;
  /** Bytes sent that this device hasn't read yet. */
  waiting?(): number;
  /** Asks this device whether it is still there. Answers once, also when it isn't. */
  isThere?(answer: (yes: boolean) => void): void;
}

export interface Session {
  readonly joined: boolean;
  message(raw: string): void;
  close(): void;
}

/** What changed the game, for a `state`. */
type Caused = NonNullable<Extract<ServerMessage, { type: "state" }>["cause"]>;

interface Device {
  conn: Connection;
  member: Member;
  /** The `seq` of the state it got when it connected. */
  joined: number;
  /** Its page goes to another room when a `match` says so. */
  moves: boolean;
  /** The games that it can show, as it said itself. */
  games: readonly string[] | undefined;
  /** It says that its camera is for the TV, but another phone may have taken its place. */
  wantsVideo?: boolean;
  /** The board where it asks to be, in a match between two homes. */
  asks?: number | undefined;
  /** Where it came from: see AskLimit. */
  address: string;
  /** When it came in. */
  since: number;
  /** Somebody said no, to this very device when `isSaid`: with this connection. */
  denied?: (Denied & { isSaid?: true }) | undefined;
  /** Its key, as keyId has it. Only for one at a board. */
  key?: string;
  /**
   * The first home let it in at the other board, and nobody there has said that it is theirs. It only throws: it answers
   * nothing, lets nobody in, and doesn't count as somebody who is there. Looked up again at every message.
   */
  isGuest: boolean;
  /** As when its connection closes. */
  leave: () => void;
  /** The key with which it wants to count, while another device that has it is asked whether it is still there. */
  claims?: string | undefined;
  /** The last `members` it got, in a match between two homes. */
  toldMembers?: string;
}

interface Room {
  code: string;
  /** By `clientId`. */
  members: Map<string, Device>;
  game: { id: string; log: GameLog } | null;
  /** People throw for the bull. There is no game then. */
  bull: BullNow | null;
  /** Somebody went back from that to the setup, and no game began since. `saved`: as in `bull`. */
  setup: { config: GameConfig; saved: string } | null;
  /** The cameras that can measure that: whether they see the board now, and until when that was so. By `clientId`. */
  eyes: Map<string, { sees: boolean; at: number }>;
  /** What belongs to each board in a match between two homes, and otherwise only under undefined. */
  parts: Map<number | undefined, Part>;
  /** Set while a takeout waits, for when it no longer has to. */
  waiting?: ReturnType<typeof setTimeout>;
  seq: number;
  /** Whether the room was last told that this is a test evening. */
  toldTest: boolean;
  /** When somebody who can say yes was last at each board. At first when the room was opened: they can be on their way. */
  thereAt: Map<number, number>;
  openedAt: number;
  /** For when a question goes to the other board. */
  asking?: ReturnType<typeof setTimeout>;
  /** The device that the first home had let in, and of which the other one said last that it is theirs. */
  kept?: string;
  computer?: ComputerTurn | undefined;
  fullTurn?: FullTurn | undefined;
  /** In the order in which they came. */
  held: HeldCommand[];
  /** The furthest that this game has been, and in which leg. Further than now when somebody took a turn back. */
  reached?: { game: string; turn: number; leg: number };
  /** Up to this turn there were turns in a leg that never was, because a correction took back the win before it. */
  neverWas?: { game: string; turn: number };
  /** What everyone was last told about the held ones. */
  toldHeld?: string | undefined;
  /** The turn that everyone was told the computer hasn't begun, because a camera still sees darts. */
  toldWaits?: number | undefined;
  /** Which turn with a fourth dart everyone was told about. */
  toldFourth?: number | undefined;
  /** What everyone was told about each home in a match between two: see asides. */
  toldBesides?: string | undefined;
  /** Of which turn everyone was told that a camera asks whether its darts are out. */
  toldOut?: number | undefined;
  /** The visit as it was last told, and the `seq` since when it has been so. */
  visit?: string;
  visitSince: number;
  /**
   * The phone whose camera is for the TV, and the one everyone was last told about. For each board in a match between two
   * homes, and otherwise only under undefined.
   */
  videos: Map<number | undefined, string>;
  toldVideos: Map<number | undefined, string>;
  /** The match of this home that waits. Undefined: it can have changed, so the next list of devices looks. */
  waits?: ReturnType<MatchRooms["waitingAt"]> | undefined;
  /** The database failed when it looked for that: when a list of devices looks again. */
  looksAgainAt?: number | undefined;
}

/** One home doesn't hold up the other: each has its own cameras and its own budget. */
interface Part {
  cameras: CameraVisits;
  /** For game commands, shared by all members at this board. */
  tokens: number;
  refilledAt: number;
}

interface BullNow {
  id: string;
  log: BullLog;
  /** The log as the database has it. */
  saved: string;
  cameras: BullCameras;
  /** Since when it is known who starts. */
  since: number;
  /** For what follows by itself. */
  timer?: ReturnType<typeof setTimeout>;
  /** What everyone was last told. */
  told?: string;
}

export const BULL_MS = {
  /** Without a camera that sees the board for so long, nobody knows what it missed. */
  away: 5000,
  /** So long people can read who starts, and say that it isn't right. */
  read: 5000,
  /** The longest that the game waits for the darts to come out. */
  dartsOut: 20_000,
  /** Without anybody in the room for so long it is over, or a game would begin by itself days later. */
  alone: 20 * 60_000,
} as const;

/** The turn that the computer plays now. In memory only: what it does next always follows from the game. */
interface ComputerTurn {
  game: string;
  turn: number;
  since: number;
  /** A person says that the darts are out. */
  dartsAreOut?: boolean;
  /** What the timer is for: a place in the game, and whether it only waits. */
  timerFor?: string;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * A turn that is full, or a bust, with the other board up after it. Nobody there can see whether the darts are out, so it
 * goes over by itself. In memory only: after a restart the time begins again.
 */
interface FullTurn {
  /** The turn and its darts: with another dart in it the time begins again. */
  is: string;
  /** Not when an undo brought it back: then somebody is looking at it, and it waits for Next. */
  timer?: ReturnType<typeof setTimeout>;
}

export const FULL_TURN_MS = 2000;
/** The computer's dart, or the end of a full turn, couldn't be saved: the database was locked, or the disk full. */
export const TRY_AGAIN_MS = 5000;
/** After the database failed when it looked for the match of a home: a list of devices that goes out looks again. */
export const LOOK_AGAIN_MS = 60_000;

/**
 * Something for a turn that hasn't begun, in a match between two homes: a dart just before the other home's turn is over,
 * or while they took it back, or what a home sent that was offline then. It is for exactly that turn of that player, and is
 * done when it begins, as if it came in then. Until then nobody gets an answer, so a phone keeps it and sends it again
 * after a restart.
 */
interface HeldCommand {
  by: string;
  op: string;
  board: number;
  game: string;
  turn: number;
  leg: number;
  type: "throw" | "visit" | "takeout";
  /** A camera saw it, and nobody tapped it. */
  isSeen: boolean;
  run: () => void;
  /** `isOut`: the darts came out of the board. */
  drop: (isOut?: boolean) => void;
}
/** Of one device: more than a turn has. */
const MAX_HELD = 8;

/** How long the computer takes, in ms. */
export const COMPUTER_MS = {
  /** From the start of its turn, or from when the darts are out, until its first dart. */
  first: 2000,
  between: 1500,
  /** From its last dart until the next player is up. */
  last: 2000,
  /** The longest that it waits for a camera that still sees darts. What it sees then can be something else. */
  dartsOut: 10_000,
} as const;

/** Evenings on which people score by hand and no camera does, to test the camera model with. Never throws. */
export interface TestEvenings {
  /** `old`: without a picture for a while, so it ends as soon as no game is going on. */
  state(room: string): "on" | "old" | null;
  /** False when it couldn't be saved. */
  turn(room: string, on: boolean): boolean;
  gameStarted(game: string): void;
  /** Whether this game started on a test evening. */
  isTest(game: string): boolean;
}

/** What came of an answer about the device that the first home let in. "answered": somebody was first. */
type GuestAnswer = { is: "out"; role: Role } | { is: "theirs" | "answered" };

/** What makes a room one for a match between two homes. */
export interface MatchRooms {
  /** Its boards, or null when the room is for one home. */
  boards(room: string): { board: number; name: string }[] | null;
  /** The board that this key is for, in this room. */
  boardOf(room: string, key: string): number | undefined;
  /** A key for one more device there. Null when that match is over. */
  addKey(room: string, board: 1 | 2): string | null;
  /** The first home lets a device in at board 2. Null when there is one already. */
  letIn(room: string, role: string): { key: string; id: string } | null;
  /** The one that came in that way, and that nobody of board 2 has answered for. */
  guest(room: string): Guest | undefined;
  /** Whether a key is of a device of its board, or of that one. Undefined when it doesn't work any more. `key`: see keyId. */
  isWhose(key: string): "theirs" | "guest" | undefined;
  guestIs(room: string, role: string): void;
  /** Both false when somebody has answered already. */
  accept(room: string, guest: string): boolean;
  takeOut(room: string, guest: string): boolean;
  /** The room of the match where the devices of this home are now. `isThere`: whether the other home is connected. */
  awayAt(home: string, isThere: (room: string) => boolean): string | null;
  /** Whether the first home goes home now, because it has waited in this room for too long. */
  goesHome(room: string, isThere: () => boolean): boolean;
  /** Whether the first home plays in its own room meanwhile. */
  isAtHome(room: string): boolean;
  /** The match that waits meanwhile, and the name of the other home's board once somebody has joined. */
  waitingAt(home: string): { room: string; name: string | null } | null;
  /** The own room of the first home. No device in the room of a match may hear it. */
  homeOf(room: string): string | null;
  /** Somebody of the other home is there, or just left. */
  seen(room: string): void;
  /** The match is over for good. */
  isClosed(room: string): boolean;
}

export interface HubOptions {
  /** A leg ends with an error once it has this many turns. The screens only know the usual ones (see computersTurn.ts). */
  maxTurns?: number;
  /**
   * A whole match ends with an error at this many turns. Together with the room budget this bounds the CPU that one room
   * can use: see the cost test in hub.test.ts.
   */
  maxGameTurns?: number;
  /** Per-connection token bucket for incoming messages. */
  burst?: number;
  messagesPerSecond?: number;
  /** Room-wide budget for game commands, summed over all members. */
  roomBurst?: number;
  /** How often a page on protocol 0 is reminded to reload. */
  legacyNoticeMs?: number;
  roomCommandsPerSecond?: number;
  now?: () => number;
  ids?: { client(): string; game(): string };
  /**
   * Told of every change in a game, after everyone in the room. `byPerson`: someone entered, corrected or took back
   * darts, on whatever device; not when a camera did, or when a visit only ended.
   */
  onGame?: (change: { game: string; turns: readonly Turn[]; byPerson: boolean }) => void;
  testEvenings?: TestEvenings;
  /** Whether a phone can show its camera on the TV. */
  video?: boolean;
  /** What a camera hears about asking for pictures (see `welcome`), or null when it may not ask. */
  asksPictures?: () => { room: boolean; ai?: string } | null;
  /** The rooms of matches between two homes. Without it every room is for one home. */
  matches?: MatchRooms;
  /** What somebody with this name threw at each double in this room, for who practises the weakest ones. */
  doublesOf?: (room: string, name: string) => DoubleRecords;
  /** Told when something failed that nobody waits for an answer to: a timer, or a connection that closed. */
  onTimerError?: (err: unknown) => void;
}

/** Messages about the camera on the TV that one device may send in a minute. To connect takes one or two. */
export const VIDEO_SIGNALS_PER_DEVICE = 20;
/** So often in a minute a device may say whether it counts, or who does. Each time everyone in the room hears it. */
export const COUNT_CHOICES_PER_DEVICE = 20;
/** What may wait for a device that doesn't read, before it gets no more of them. One is 18 KB at most, as JSON. */
const VIDEO_WAITING_BYTES = 64 * 1024;
/** A test evening ends when no phone in the room has saved pictures for this long. */
export const TEST_WITHOUT_PICTURES_MS = 5 * 60_000;
export const MAX_MEMBERS_PER_ROOM = 16;
/** With the key that the first home gave: the one device, and a few connections of it that nobody has seen close yet. */
export const MAX_GUEST_CONNECTIONS = 4;
export const ROOM_COMMANDS_PER_SECOND = 10;

class HubError extends Error {
  constructor(
    readonly code: Extract<ErrorCode, "no-game" | "game-too-long" | "game-moved" | "forbidden">,
    message: string,
  ) {
    super(message);
  }
}

/** WebSocket close codes the hub uses. `later` is a standard one: a page tries again by itself. */
export const CLOSE = { ...CLOSE_CODES, later: 1013 } as const;

const moved = () => new HubError("game-moved", "The game moved on before this was sent");
const changedJustNow = () => new GameError("no-such-dart", "That dart changed just now");

/** Without anybody at a board for so long, nobody there can say who belongs at it. As long as "offline" on the screens. */
export const NOBODY_THERE_MS = 5000;
/**
 * And after so long the first home can say it for the other board. Much longer: a phone that locks its screen is away for
 * 5 seconds all the time, and whoever is let in throws for that home.
 */
export const OTHER_HOME_SAYS_MS = 120_000;

/** The board of the home that joined. The first one can also play in its own room meanwhile. */
const OTHER_HOME = 2;

/** What a page of Knurl can show that doesn't say it itself: then it is from before the games of the newer kind. */
const FIRST_GAMES: readonly string[] = ["x01", "cricket", "clock", "bobs27", "checkout"];

const RELOAD_NOTICE = "Knurl was updated. Reload this page.";
const THROW_FOR_BULL = "They are throwing for the bull. Reload this page.";
const COMPUTER_THROWS = "The computer is throwing";
const OTHERS_THROW = "The other board is up";
const ONLY_THROWS = "This phone can only throw in this match.";
/** Ops remembered per game (far more than a phone queues while offline), and games remembered. */
const OPS_PER_GAME = 128;
const GAMES_WITH_OPS = 1000;

const ROOM_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function randomId(prefix: string): string {
  return `${prefix}_${randomBytes(6).toString("hex")}`;
}

export function randomRoomCode(length = 6): string {
  const bytes = randomBytes(length);
  return Array.from(bytes, (b) => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join("");
}

/** Rooms, members and live games. Applies game commands with the rules engine and saves every change. */
export class Hub {
  private readonly rooms = new Map<string, Room>();
  private readonly maxTurns: number | undefined;
  private readonly maxGameTurns: number;
  private readonly burst: number;
  private readonly perSecond: number;
  private readonly roomBurst: number;
  private readonly legacyNoticeMs: number;
  /**
   * The most recent ops applied per game, so a command sent again (after a lost connection) is not applied
   * twice. Kept per game rather than per room: a room is dropped from memory when its last device leaves,
   * which is exactly when a phone that lost its connection needs this.
   */
  private readonly ops = new Map<string, string[]>();
  /**
   * Where each remembered op was applied: recognised in that room, also after its game was replaced. `late`: a
   * camera's report that came too late, or was queued behind one: it is done with, but what follows can't build on it.
   */
  private readonly opGames = new Map<string, { room: string; game: string; late?: boolean }>();
  private readonly roomPerSecond: number;
  private readonly now: () => number;
  private readonly onGame: HubOptions["onGame"];
  private readonly tests: TestEvenings | undefined;
  private readonly onTimerError: (err: unknown) => void;
  private readonly video: boolean;
  private readonly asksPictures: () => { room: boolean; ai?: string } | null;
  private readonly matches: MatchRooms | undefined;
  private readonly doublesOf: HubOptions["doublesOf"];
  /** Who asks to be at a board of a match. */
  readonly asks: AskLimit;
  private readonly countNumbers = new CountNumbers();
  /** For rooms with a test evening: when a phone there last had saving on. Kept when everyone leaves for a moment. */
  private readonly savedAt = new Map<string, number>();
  private readonly ids: { client(): string; game(): string };

  constructor(
    private readonly store: Store,
    options: HubOptions = {},
  ) {
    this.maxTurns = options.maxTurns;
    this.maxGameTurns = options.maxGameTurns ?? MAX_TURNS_PER_GAME;
    this.burst = options.burst ?? 30;
    this.perSecond = options.messagesPerSecond ?? 10;
    this.roomBurst = options.roomBurst ?? 30;
    this.legacyNoticeMs = options.legacyNoticeMs ?? 3000;
    this.roomPerSecond = options.roomCommandsPerSecond ?? ROOM_COMMANDS_PER_SECOND;
    this.now = options.now ?? Date.now;
    this.onGame = options.onGame;
    this.tests = options.testEvenings;
    this.onTimerError = options.onTimerError ?? (() => undefined);
    this.video = options.video ?? false;
    this.asksPictures = options.asksPictures ?? (() => null);
    this.matches = options.matches;
    this.doublesOf = options.doublesOf;
    this.asks = new AskLimit(this.now);
    this.ids = options.ids ?? { client: () => randomId("c"), game: () => randomId("g") };
  }

  /**
   * For everything that is no answer to a message: timers, and a connection that closes. The database can be locked then, or
   * the disk full, and an error that nobody catches there stops the server, for every room. Returns whether it worked.
   */
  private quietly(work: () => void): boolean {
    try {
      work();
      return true;
    } catch (err) {
      this.onTimerError(err);
      return false;
    }
  }

  /** Creates a room with a fresh code. */
  createRoom(): string {
    for (;;) {
      const code = randomRoomCode();
      if (this.store.createRoom(code)) return code;
    }
  }

  /** Codes of rooms with someone connected. */
  liveRooms(): ReadonlySet<string> {
    return new Set(this.rooms.keys());
  }

  /** Live view of a room for the REST API. */
  roomInfo(code: string): { members: Member[]; game: { id: string; log: GameLog } | null } | undefined {
    if (!this.store.roomExists(code)) return undefined;
    const room = this.rooms.get(code);
    if (room) return { members: this.membersOf(room), game: room.game };
    const g = this.store.currentGame(code);
    return { members: [], game: g ? { id: g.id, log: g.log } : null };
  }

  /** For how long nobody has been at this board who can say yes, or null when somebody is there. */
  private emptyFor(room: Room, board: number): number | null {
    if ([...room.members.values()].some((d) => canAnswer(d) && d.member.board === board)) return null;
    return this.now() - (room.thereAt.get(board) ?? room.openedAt);
  }

  /**
   * At which board somebody has to say who belongs at this one: there. For the board of the other home also at the first
   * one, when nobody has been there for long enough: otherwise a home whose only phone lost its key could never come back.
   * Never the other way round: the devices of the first home get in through their own room. Undefined when nobody can say it.
   */
  private whoAnswers(room: Room, board: number): number | undefined {
    const isAt = (b: number) => (this.emptyFor(room, b) ?? 0) < NOBODY_THERE_MS;
    if (isAt(board)) return board;
    return this.emptyFor(room, board)! >= OTHER_HOME_SAYS_MS && isAt(1) ? 1 : undefined;
  }
  /** Nothing happens when a board has been empty for long enough, and then the question goes to the other one. */
  private lookWhoAnswersLater(room: Room): void {
    clearTimeout(room.asking);
    if (![...room.members.values()].some((d) => d.asks !== undefined)) return;
    const next = [
      [1, NOBODY_THERE_MS],
      [OTHER_HOME, NOBODY_THERE_MS],
      [OTHER_HOME, OTHER_HOME_SAYS_MS],
    ]
      .map(([board, ms]) => ms! - (this.emptyFor(room, board!) ?? Infinity))
      .filter((ms) => ms > 0);
    if (next.length === 0) return;
    room.asking = setTimeout(
      () => {
        this.quietly(() => this.broadcastMembers(room));
        this.lookWhoAnswersLater(room);
      },
      Math.min(...next),
    );
    room.asking.unref();
  }

  /** What a device hears that comes in from this address. Nothing about a no for another one that is still there beside it. */
  private deniedAt(room: Room, address: string): Denied | undefined {
    const no = this.asks.denied(room.code, address);
    // After the third one nobody there can ask any more. The others are over after a minute.
    if (!no || no.times >= MAX_NOES) return no;
    const isAbout = (d: Device) => d.address === address && d.denied?.isSaid === true;
    return this.now() >= no.until || [...room.members.values()].some(isAbout) ? undefined : no;
  }

  /** Whether this device can ask for a board now: see AskLimit. */
  private mayAsk(room: Room, device: Device): boolean {
    const { address, since } = device;
    const isAnother =
      !device.denied?.isSaid &&
      [...room.members.values()].some((d) => d !== device && d.address === address && d.denied?.isSaid === true);
    // With this connection it can have been there before the no that it got itself.
    return this.asks.allows(room.code, address, { since: device.denied?.isSaid ? Infinity : since, isAnother });
  }

  /**
   * Whether this device can still be here with its key. Another server can have taken it out, or somebody can have said there
   * that it is theirs.
   */
  private stillFits(room: Room, device: Device): boolean {
    if (device.key === undefined) return true;
    const whose = this.matches!.isWhose(device.key);
    if (whose === undefined) {
      goAway(device);
      return false;
    }
    if (device.isGuest !== (whose === "guest")) {
      device.isGuest = whose === "guest";
      this.lookWhoAnswersLater(room);
      this.broadcastMembers(room);
    }
    return true;
  }

  /** Board `by` says that this device is theirs, or takes it out. Nothing when somebody has answered already. */
  private answerAboutGuest(room: Room, by: number, id: string, ours: boolean): GuestAnswer {
    const guest = this.matches!.guest(room.code);
    const theirs = [...room.members.values()].filter((d) => d.isGuest);
    if (guest?.id !== id) {
      this.broadcastMembers(room);
      return { is: room.kept === id ? "theirs" : "answered" };
    }
    let out = false;
    if (ours) {
      if (this.matches!.accept(room.code, id)) {
        room.kept = id;
        for (const d of theirs) d.isGuest = false;
      }
    } else if (this.matches!.takeOut(room.code, id)) {
      out = true;
      this.asks.tookOut(room.code, id, by);
      theirs.forEach(goAway);
      for (const d of room.members.values())
        if (canAnswer(d) && d.member.board !== by) d.conn.send({ type: "board.out", role: guest.role, by });
    }
    this.lookWhoAnswersLater(room);
    this.broadcastMembers(room);
    this.tellAsides(room);
    return out ? { is: "out", role: guest.role } : { is: "answered" };
  }

  /** Board `by` takes that device out, on a page that isn't connected to the room. */
  takeGuestOut(code: string, by: number, id: string): GuestAnswer["is"] {
    const room = this.rooms.get(code);
    if (room) return this.answerAboutGuest(room, by, id, false).is;
    if (!this.matches!.takeOut(code, id)) return "answered";
    this.asks.tookOut(code, id, by);
    return "out";
  }

  /** Where the devices of this home play now: in the room of a match, or null when that is here. */
  private awayAt(room: Room): string | null {
    return this.matches?.awayAt(room.code, (match) => this.isOtherHomeIn(match)) ?? null;
  }

  private isOtherHomeIn(match: string): boolean {
    return [...(this.rooms.get(match)?.members.values() ?? [])].some((d) => d.member.board === OTHER_HOME);
  }

  /**
   * To the room of its match, or back when the first home plays in its own room. It hears this every time it comes in, so
   * nothing depends on one message: a device that misses it is in one of the two rooms, and is sent on from there. Which
   * room is its own, only that device knows.
   */
  private sendOn(room: Room, { conn, member, moves }: Device): void {
    if (!moves || !this.matches) return;
    if (this.boardsOf(room)) {
      // Also one without a board: a phone of the first home that nobody has asked yet where it is. One of the other home
      // doesn't know another room, so it stays.
      if (member.board !== OTHER_HOME && this.matches.isAtHome(room.code)) conn.send({ type: "match" });
      return;
    }
    const match = this.awayAt(room);
    const key = match && this.matches.addKey(match, 1);
    if (key) conn.send({ type: "match", room: match, key });
  }

  /** The first home is in its match again. Its devices that couldn't go home stop saying that the others are there. */
  isBack(match: string): void {
    for (const { conn, member, moves } of this.rooms.get(match)?.members.values() ?? [])
      if (moves && member.board === 1) conn.send({ type: "match", room: match });
  }

  /** The devices in this room belong in another one now. */
  moveDevices(code: string): void {
    const room = this.rooms.get(code);
    for (const device of room?.members.values() ?? []) this.sendOn(room!, device);
  }

  /** A board got another name. That is saved already, so who asked for it gets its answer whatever happens here. */
  boardsChanged(code: string): void {
    const room = this.rooms.get(code);
    if (room) this.quietly(() => this.broadcastMembers(room));
    this.tellHome(code);
  }

  /** The first home can be playing in its own room: there it hears that somebody of the other home came or went. */
  private tellHome(match: string): void {
    this.quietly(() => {
      const home = this.matches?.homeOf(match);
      const room = home ? this.rooms.get(home) : undefined;
      if (!room) return;
      room.waits = undefined;
      this.broadcastMembers(room);
    });
  }

  /** What the devices in a home's own room hear about its match. One that this home let in itself is nobody of the other one. */
  private waitingFor(room: Room): Extract<ServerMessage, { type: "members" }>["waiting"] {
    const { matches } = this;
    if (!matches) return undefined;
    if (room.waits === undefined || (room.looksAgainAt !== undefined && this.now() >= room.looksAgainAt)) {
      // The list goes out without it when the database fails.
      room.waits = null;
      const isDone = this.quietly(() => {
        // The first home can have waited too long, and then it plays at home from now on.
        this.awayAt(room);
        room.waits = matches.waitingAt(room.code);
      });
      room.looksAgainAt = isDone ? undefined : this.now() + LOOK_AGAIN_MS;
    }
    const match = room.waits;
    if (!match) return undefined;
    const there = this.rooms.get(match.room)?.members.values() ?? [];
    const connected = [...there].some((d) => d.member.board === OTHER_HOME && !d.isGuest);
    return { ...(match.name !== null && { name: match.name }), connected };
  }

  /** Everybody has to leave. What they still send counts for nothing: every message is looked at. */
  closeMatch(code: string): void {
    for (const { conn } of this.rooms.get(code)?.members.values() ?? [])
      conn.close(CLOSE.matchOver, "the match is over");
    this.tellHome(code);
  }

  /**
   * Starts or ends a test evening, for the whole room and only between games, so that each game is all test or not at
   * all. `by`: the phone that asks, which has to be in the room, and to save pictures when it starts one.
   */
  turnTestEvening(code: string, by: string, on: boolean): "done" | "not-there" | "playing" | "failed" {
    const room = this.rooms.get(code);
    const phone = room?.members.get(by)?.member;
    if (!room || !this.tests || phone?.role !== "camera" || (on && !phone.camera?.pictures)) return "not-there";
    // Then nobody at the other board could score either.
    if (this.boardsOf(room)) return "not-there";
    if (this.isPlaying(room)) return "playing";
    const done = this.tests.turn(room.code, on);
    this.tellTestEvening(room);
    this.tellBull(room);
    return done ? "done" : "failed";
  }

  /** Whether this device is a camera in that room now. */
  isCamera(code: string, id: string): boolean {
    return this.rooms.get(code)?.members.get(id)?.member.role === "camera";
  }

  /**
   * Whether no camera scores in this room now. During a game that is what it was when the game started: someone can take
   * back the last dart of a game that was over, after the test evening has started or ended.
   */
  private isTestEvening(room: Room, playing = this.isPlaying(room)): boolean {
    const state = this.tests?.state(room.code) ?? null;
    if (state !== null && (savesPictures(room) || !this.savedAt.has(room.code))) {
      this.savedAt.set(room.code, this.now());
    }
    if (playing) return this.tests?.isTest(room.game!.id) ?? false;
    if (state === null) return false;
    const without = this.now() - this.savedAt.get(room.code)!;
    if (state === "on" && without < TEST_WITHOUT_PICTURES_MS) return true;
    // The next game shouldn't go without a camera that scores by surprise.
    this.tests!.turn(room.code, false);
    this.savedAt.delete(room.code);
    return false;
  }

  private tellTestEvening(room: Room): void {
    if (this.isTestEvening(room) !== room.toldTest) this.broadcastMembers(room);
  }

  private isPlaying(room: Room): boolean {
    return room.game !== null && !gameState(room.game.log).finished;
  }

  /**
   * `gate`: whether this connection may still try to join a room. `mayPassOn`: whether its address may send another message
   * about the camera on the TV. `address`: for who asks to be at a board.
   */
  open(conn: Connection, gate?: JoinGate, mayPassOn: () => boolean = () => true, address = "unknown"): Session {
    let joined: { room: Room; member: Member } | null = null;
    // A page on protocol 0, from before state messages changed: see legacyHello.
    let legacy: ReturnType<typeof setInterval> | null = null;
    let tokens = this.burst;
    let refilledAt = this.now();
    let warnedAt = -Infinity;
    const signals = new MinuteLimit(VIDEO_SIGNALS_PER_DEVICE, this.now);
    const choices = new MinuteLimit(COUNT_CHOICES_PER_DEVICE, this.now);
    const error = (code: ErrorCode, message: string, id?: string) =>
      conn.send({ type: "error", code, message, ...(id !== undefined && { id }) });
    const allow = () => {
      const t = this.now();
      tokens = Math.min(this.burst, tokens + ((t - refilledAt) / 1000) * this.perSecond);
      refilledAt = t;
      if (tokens >= 1) {
        tokens -= 1;
        return true;
      }
      if (t - warnedAt >= 1000) {
        warnedAt = t;
        error("rate-limited", "Too many messages; slow down");
      }
      return false;
    };

    const session = {
      get joined() {
        return joined !== null || legacy !== null;
      },
      /** `again`: it was held until now. `expect`: where it counts, when that isn't what it said itself. */
      message: (raw: string, again?: { at: number; expect: { game: string; turn: number; darts: number } }) => {
        if (!again && !allow()) return;
        if (legacy) return error("bad-message", RELOAD_NOTICE);
        if (!joined && helloProtocol(raw) === 0) {
          legacy = this.legacyHello(raw, conn, () => error("bad-message", RELOAD_NOTICE));
          return;
        }
        const parsed = parseClientMessage(raw);
        if (!parsed.ok) {
          // A page loaded before an update speaks the old protocol: tell it to reload instead of failing quietly.
          if (!joined && isOtherProtocolHello(raw)) {
            error("bad-message", RELOAD_NOTICE, parsed.id);
            return conn.close(CLOSE.outdated, "protocol changed");
          }
          return error("bad-message", parsed.error, parsed.id);
        }
        const msg = parsed.value;
        // Somebody can have stopped the match on another server, which knows nothing of the devices here.
        if (joined && this.boardsOf(joined.room) && this.matches!.isClosed(joined.room.code))
          return this.closeMatch(joined.room.code);
        if (joined && !this.stillFits(joined.room, joined.room.members.get(joined.member.clientId)!)) return;
        if (msg.type === "ping") {
          // Every page sends these all the time, also when nothing else happens.
          if (joined?.room.toldTest) this.tellTestEvening(joined.room);
          // The TV of the first home doesn't hang in an empty room.
          if (joined?.member.board === 1) {
            const { code } = joined.room;
            this.quietly(() => {
              if (this.matches!.goesHome(code, () => this.isOtherHomeIn(code))) this.moveDevices(code);
            });
          }
          // The camera that asked can have gone silent.
          if (joined?.room.toldOut !== undefined) this.tellAsides(joined.room);
          return conn.send({ type: "pong" });
        }
        if (msg.type === "hello") {
          if (joined) return error("bad-message", "Already joined", msg.id);
          // A right key always gets in. Nobody can guess one, and others at the same address may have tried wrong ones.
          const board = msg.key === undefined ? undefined : this.matches?.boardOf(msg.room, msg.key);
          if (board === undefined && gate && !gate.allows(msg.room)) return conn.close(CLOSE.later, "try again later");
          if (!this.store.roomExists(msg.room)) {
            gate?.noSuchRoom();
            error("no-room", `Room ${msg.room} does not exist`, msg.id);
            return conn.close(CLOSE.noRoom, "no such room");
          }
          // The keys of a match that is over don't work any more, but they are no wrong ones. The page has to stop trying.
          if (this.matches?.isClosed(msg.room)) return conn.close(CLOSE.matchOver, "the match is over");
          if (gate && msg.key !== undefined && board === undefined && this.matches?.boards(msg.room)) {
            if (!gate.allowsKey()) return conn.close(CLOSE.later, "try again later");
            gate.wrongKey();
          }
          const known = this.rooms.get(msg.room);
          // The device can come from another server, where the game went on.
          if (known) this.refresh(known);
          const room = this.room(msg.room);
          const key = board === undefined ? undefined : keyId(msg.key!);
          const isGuest = key !== undefined && this.matches!.isWhose(key) === "guest";
          // It has a place of its own, so it never takes one of that board.
          const beside = [...room.members.values()].filter((d) => d.member.board === board && d.isGuest === isGuest);
          if (beside.length >= (isGuest ? MAX_GUEST_CONNECTIONS : MAX_MEMBERS_PER_ROOM)) {
            error("forbidden", "This room is full", msg.id);
            if (room.members.size === 0) this.rooms.delete(room.code);
            return conn.close(CLOSE.roomFull, "room full");
          }
          if (!canShow(room, msg)) {
            error("bad-message", RELOAD_NOTICE, msg.id);
            if (room.members.size === 0) this.rooms.delete(room.code);
            return conn.close(CLOSE.outdated, "another game");
          }
          const member: Member = {
            ...{ clientId: this.ids.client(), role: msg.role, ...(msg.name && { name: msg.name }) },
            ...(board !== undefined && { board }),
          };
          // A new number, so what a camera made before this is always older.
          room.seq++;
          const denied = board === undefined && this.boardsOf(room) ? this.deniedAt(room, address) : undefined;
          room.members.set(member.clientId, {
            ...{ conn, member, joined: room.seq, moves: msg.moves === true, address, since: this.now(), denied },
            games: msg.games,
            leave: () => session.close(),
            ...{ isGuest, ...(key !== undefined && { key }) },
          });
          if (isGuest) this.quietly(() => this.matches!.guestIs(room.code, msg.role));
          if (board === OTHER_HOME) this.quietly(() => this.matches!.seen(room.code));
          joined = { room, member };
          gate?.wasIn(room.code);
          this.store.touchRoom(room.code);
          const asksPictures = member.role === "camera" ? this.asksPictures() : null;
          conn.send({
            type: "welcome",
            protocol: PROTOCOL_VERSION,
            room: room.code,
            clientId: member.clientId,
            role: member.role,
            ...(this.video && { video: true, counts: true }),
            ...(this.matches && { twoHomes: {} }),
            ...(asksPictures && { asksPictures }),
            ...(board !== undefined && { board }),
          });
          room.waits = undefined;
          this.broadcastMembers(room);
          if (board === OTHER_HOME) this.tellHome(room.code);
          // In any game: the phone's last dart may have ended a game that has since been replaced.
          const applied = msg.pending?.filter((op) => this.opGames.get(op)?.room === room.code);
          conn.send({ ...this.stateMessage(room), ...(applied && { applied }) });
          this.letBullGoOn(room);
          this.letComputerPlay(room);
          this.letFullTurnEnd(room);
          this.sendOn(room, room.members.get(member.clientId)!);
          return;
        }
        if (!joined) return error("not-joined", "Send hello first", msg.id);
        const { room, member } = joined;
        if (msg.type === "video.signal") {
          // The camera page holds back its darts at an error about too many messages, so there is none about these.
          if (signals.allows("") && mayPassOn()) this.passOn(room, member, msg);
          return;
        }
        if (msg.type === "count.signal") {
          if (signals.allows("") && mayPassOn()) this.passToCount(room, member, msg);
          return;
        }
        if (msg.type === "count.offer" || msg.type === "count.answer") {
          const device = room.members.get(member.clientId)!;
          const role = msg.type === "count.offer" ? "scoreboard" : "camera";
          const isNowhere = member.board === undefined && this.boardsOf(room) !== null;
          if (!this.video || member.role !== role || device.isGuest || isNowhere)
            return error("forbidden", `This device cannot send ${msg.type}`, msg.id);
          // Without an error: see above.
          if (!choices.allows("")) return;
          if (msg.type === "count.offer") this.offerToCount(room, device, msg);
          else this.chooseWhoCounts(room, device, msg);
          return;
        }
        if (msg.type === "board.ask") {
          if (!this.boardsOf(room) || member.board !== undefined)
            return error("forbidden", "Only a device without a board can ask for one", msg.id);
          const device = room.members.get(member.clientId)!;
          if (msg.board !== null && !this.mayAsk(room, device))
            return error("rate-limited", "Wait a moment before you ask again", msg.id);
          device.asks = msg.board ?? undefined;
          if (msg.board !== null) device.denied = undefined;
          this.lookWhoAnswersLater(room);
          return this.broadcastMembers(room);
        }
        if (msg.type === "board.answer") {
          const asker = room.members.get(msg.to);
          // It can have asked for another board since, or somebody has come to that board who has to say it now.
          if (asker?.asks !== msg.board) return this.broadcastMembers(room);
          const me = room.members.get(member.clientId)!;
          if (!canAnswer(me) || member.board !== this.whoAnswers(room, msg.board))
            return error("forbidden", "Somebody at that board has to say it", msg.id);
          if (!msg.yes) {
            asker.asks = undefined;
            this.asks.saidNo(room.code, asker.address, me.member.board);
            asker.denied = { ...this.asks.denied(room.code, asker.address)!, isSaid: true };
            return this.broadcastMembers(room);
          }
          // First, so that the question is still there when this fails.
          let key: string | null;
          if (member.board === msg.board) key = this.matches!.addKey(room.code, msg.board as 1 | 2);
          else {
            const letIn = this.matches!.letIn(room.code, asker.member.role);
            if (!letIn) {
              error("forbidden", "Take out the device that you let in first", msg.id);
              return this.broadcastMembers(room);
            }
            this.asks.letIn(letIn.id, asker.address);
            key = letIn.key;
          }
          asker.asks = undefined;
          if (key) asker.conn.send({ type: "match", room: room.code, key });
          return this.broadcastMembers(room);
        }
        if (msg.type === "board.guest") {
          const me = room.members.get(member.clientId)!;
          // Whoever let it in can take it out again, but only the other home can say that it is theirs.
          if (!this.boardsOf(room) || !canAnswer(me) || (msg.ours && member.board !== OTHER_HOME))
            return error("forbidden", "Somebody at that board has to say it", msg.id);
          const what = this.answerAboutGuest(room, me.member.board, msg.guest, msg.ours);
          if (msg.ours) return;
          if (what.is === "out") conn.send({ type: "board.out", role: what.role, by: me.member.board });
          else conn.send({ type: "board.kept", theirs: what.is === "theirs" });
          return;
        }
        if (msg.type === "camera.status") {
          if (member.role !== "camera") return error("forbidden", `A ${member.role} cannot send ${msg.type}`, msg.id);
          const doubts = msg.doubtsDartsOut === true || msg.asksDartsOut === true;
          const { cameras } = this.partOf(room, member.board);
          cameras.setStatus(member.clientId, msg.status, msg.view, this.now(), this.question(room, msg), doubts);
          this.leaveBullToPeople(room);
          this.canMeasureBull(room, member.clientId, msg.status === "watching" && msg.measuresBull === true);
          // Telling the room is a message to everyone, so it draws on the room's budget, but never on the half that is
          // left for darts. If it has to wait, the camera's next status tells it.
          const status = msg.status === "off" ? undefined : msg.status;
          const pictures = status !== undefined && msg.pictures === true;
          const savedBefore = member.camera?.pictures ?? false;
          const asksDartsOut = status !== undefined && msg.asksDartsOut === true;
          const doubtsTwenty = status !== undefined && msg.doubtsTwenty === true;
          const leavesTurn = status === undefined ? undefined : msg.leavesTurn;
          const missesDart = status === undefined ? undefined : msg.missesDart;
          const asksEmpty = status !== undefined && msg.asksEmpty === true;
          this.wantsVideo(room, member.clientId, status !== undefined && msg.video === true);
          const isNews =
            member.camera?.status !== status ||
            savedBefore !== pictures ||
            (member.camera?.asksDartsOut ?? false) !== asksDartsOut ||
            (member.camera?.doubtsTwenty ?? false) !== doubtsTwenty ||
            member.camera?.leavesTurn !== leavesTurn ||
            member.camera?.missesDart !== missesDart ||
            (member.camera?.asksEmpty ?? false) !== asksEmpty ||
            room.videos.get(member.board) !== room.toldVideos.get(member.board);
          if (isNews && this.roomAllows(room, member.board, this.roomBurst / 2)) {
            if (status)
              member.camera = {
                ...{ status, ...(pictures && { pictures }) },
                ...{ ...(asksDartsOut && { asksDartsOut }), ...(doubtsTwenty && { doubtsTwenty }) },
                ...(leavesTurn !== undefined && { leavesTurn }),
                ...{ ...(missesDart !== undefined && { missesDart }), ...(asksEmpty && { asksEmpty }) },
              };
            else delete member.camera;
            // It says itself that it stopped, so there is no need to wait for it.
            if (savedBefore && !savesPictures(room) && this.savedAt.has(room.code))
              this.savedAt.set(room.code, -Infinity);
            this.broadcastMembers(room);
          }
          this.tellTestEvening(room);
          if (room.bull && this.roomAllows(room, member.board, this.roomBurst / 2)) this.tellBull(room);
          this.letBullGoOn(room);
          this.endWaitingVisit(room);
          this.letComputerPlay(room);
          if (this.waitsForDarts(room) !== room.toldWaits) this.tellAsides(room);
          if (
            JSON.stringify(this.asides(room)) !== room.toldBesides &&
            this.roomAllows(room, member.board, this.roomBurst / 2)
          )
            this.tellAsides(room);
          if (this.dartsOut(room) !== room.toldOut && this.roomAllows(room, member.board, this.roomBurst / 2))
            this.tellAsides(room);
          return;
        }
        if (msg.type === "bull") {
          if (!this.roomAllows(room, member.board))
            return error("rate-limited", "This room is busy; slow down", msg.id);
          try {
            return this.sayBull(room, msg);
          } catch (e) {
            if (e instanceof GameError || e instanceof HubError) return error(e.code, e.message, msg.id);
            throw e;
          }
        }
        if (room.members.get(member.clientId)!.isGuest && (msg.type === "game.start" || msg.type === "game.abandon"))
          return error("forbidden", ONLY_THROWS, msg.id);
        const isOwnCorrection =
          member.role === "camera" && (msg.type === "correct" || msg.type === "remove") && msg.source !== "manual";
        if (!ROLE_COMMANDS[member.role].includes(msg.type) || isOwnCorrection) {
          return error("forbidden", `A ${member.role} cannot send ${msg.type}`, msg.id);
        }
        const op = isQueueable(msg) && msg.op !== undefined ? msg.op : null;
        // Sent again after a lost connection, but already applied: confirm it, change nothing.
        if (op !== null && this.opGames.get(op)?.room === room.code) return conn.send({ type: "ack", op });
        if (!again && !this.roomAllows(room, member.board))
          return error("rate-limited", "This room is busy; slow down", msg.id);
        if (room.bull) {
          const isForIt = isQueueable(msg) && msg.expect?.game === room.bull.id;
          if (!isReport(msg) || !msg.view) {
            // Two people can press Start at the same moment, and a phone can send what it kept for the last game. A page
            // that doesn't know about the bull shows no list.
            const isStart = msg.type === "game.start" && "bull" in msg.config && msg.config.bull === true;
            const knows = isStart || (isQueueable(msg) && msg.expect !== undefined);
            return error("game-moved", knows ? moved().message : THROW_FOR_BULL, msg.id);
          }
          const { id } = room.bull;
          if (isForIt) this.seesBull(room, msg, member.clientId);
          if (op === null) return;
          this.rememberOp(room.code, id, op, !isForIt);
          return conn.send({ type: "ack", op, ...(!isForIt && { result: "late" as const }) });
        }
        if (again && isQueueable(msg)) msg.expect = { ...msg.expect, ...again.expect };
        // Sent again on the same connection, as a page does after "slow down": it is still waiting.
        if (!again && room.held.some((c) => c.by === member.clientId && c.op === op)) return;
        if (!again && isQueueable(msg) && this.isForTheNext(room, member, msg))
          msg.expect = { ...msg.expect!, turn: msg.expect!.turn + 1, darts: 0 };
        const turnAhead = again || op === null ? null : this.turnAhead(room, member, msg);
        if (turnAhead !== null && isQueueable(msg)) {
          const { id: game, log } = room.game!;
          const at = this.now();
          const isSeen = msg.type !== "visit" && msg.view !== undefined && !isTap(msg);
          // A dart from a moment too early says itself that it is for the turn before.
          const expect = msg.expect!.turn === turnAhead ? msg.expect! : { game, turn: turnAhead, darts: 0 };
          room.held.push({
            ...{
              by: member.clientId,
              op: op!,
              board: member.board!,
              game,
              turn: turnAhead,
              leg: gameState(log).leg,
              isSeen,
            },
            type: msg.type,
            run: () => session.message(raw, { at, expect }),
            drop: (isOut = false) => {
              if (!isSeen) return error("game-moved", "The game moved on before this was sent", msg.id);
              if (isOut && msg.type === "throw" && msg.view) {
                const s = gameState(room.game!.log);
                this.partOf(room, member.board).cameras.threwEarly(msg.view, { ...msg.dart, at }, s, s.turnIndex);
              }
              this.rememberOp(room.code, game, op!, true);
              conn.send({ type: "ack", op: op!, result: "late" });
            },
          });
          return this.tellAsides(room);
        }
        let cause: Cause | null = msg.type === "remove" ? null : msg;
        let noDart: Dart | undefined;
        try {
          if (msg.type === "takeout" && !msg.view && this.isOverAlready(room, member, msg)) {
            if (op !== null) {
              this.rememberOp(room.code, room.game!.id, op);
              conn.send({ type: "ack", op });
            }
            return;
          }
          if (!(member.role === "camera" && isReport(msg) && !isTap(msg))) this.refuseOtherBoard(room, member, msg);
          if (member.role === "camera" && isReport(msg) && !isTap(msg) && room.game && this.isTestEvening(room)) {
            if (op !== null) {
              this.rememberOp(room.code, room.game.id, op, true);
              conn.send({ type: "ack", op, result: "late" });
            }
            return;
          }
          // Next, or Darts out on a camera phone: somebody sees that the board is empty.
          if (msg.type === "takeout" && (member.role !== "camera" || isTap(msg)) && this.isForWaiting(room, msg)) {
            room.computer!.dartsAreOut = true;
            if (op !== null) {
              this.rememberOp(room.code, room.game!.id, op);
              conn.send({ type: "ack", op });
            }
            this.letComputerPlay(room);
            return this.tellAsides(room);
          }
          if (member.role === "camera" && isReport(msg)) {
            // First what was due by now, so this dart never lands on a visit that should be over.
            this.endWaitingVisit(room);
            const { cameras } = this.partOf(room, member.board);
            // The camera whose takeout waits sees a dart that isn't from that visit: the takeout was real. Not when the next
            // player is at the other board: then the dart is still of this one.
            if (msg.type === "throw" && room.game && this.isUpNext(room, member.board)) {
              const s = gameState(room.game.log);
              const sighting = { ...msg.dart, at: this.now() };
              if (cameras.isNextPlayers(msg.view, sighting, s, room.game.id)) this.endVisit(room, member);
            }
            const isElsewhere = this.isElsewhere(room, member.board);
            if ((this.computerIsUp(room) || isElsewhere) && !isTap(msg)) {
              // Whatever it sees, the computer or the other home didn't throw it. That the board is empty is good to know.
              if (msg.type === "takeout" && msg.view) {
                cameras.sawOutLater(msg.view, this.now());
                this.dropSeen(room, member.board);
              }
              const view = msg.view ?? { id: member.clientId, visit: 0 };
              const seen = msg.view?.seq;
              const queued = seen !== undefined && seen < room.members.get(member.clientId)!.joined;
              if (msg.type === "throw") {
                const sighting = { ...msg.dart, at: this.now(), ...(queued && { queued }) };
                const s = gameState(room.game!.log);
                cameras.threwEarly(view, sighting, s, s.turnIndex);
                if (isElsewhere && msg.view) cameras.sawFourth(msg.view, msg.dart, s);
              } else if (hasPeople(room.game!.log, member.board)) cameras.earlyOut(view, queued);
              if (op !== null) {
                this.rememberOp(room.code, room.game!.id, op, true);
                conn.send({ type: "ack", op, result: "late" });
              } else if (msg.type === "throw")
                error("turn-closed", isElsewhere ? OTHERS_THROW : COMPUTER_THROWS, msg.id);
              this.letComputerPlay(room);
              return this.tellAsides(room);
            }
            const report = this.applyReport(room, msg, member.clientId, again?.at);
            if (op !== null && room.game) {
              this.rememberOp(room.code, room.game.id, op, report.unsure ?? report.result === "late");
            }
            // A takeout that waits gets no `result`: pages from before that would drop an answer they don't know, and
            // then wait for it forever.
            if (op !== null && (report.result || report.waits)) {
              conn.send({ type: "ack", op, ...(report.result && { result: report.result }) });
            }
            if (!report.cause) return this.tellAsides(room);
            cause = report.cause;
          } else {
            const before = room.game && gameState(room.game.log);
            // It may be over by now. The new game may be one of a test, but doesn't keep it going.
            const test = msg.type === "game.start" && this.isTestEvening(room, false);
            const back = msg.type === "correct" || msg.type === "remove" ? this.givesBack(room, msg) : null;
            this.apply(room, msg);
            if (room.bull) {
              for (const { cameras } of room.parts.values()) cameras.newGame(this.now());
              return this.gameChanged(room);
            }
            if (msg.type === "game.start") {
              for (const { cameras } of room.parts.values()) cameras.newGame(this.now());
              if (test) this.tests!.gameStarted(room.game!.id);
            } else if (before && room.game) {
              const after = gameState(room.game.log);
              const { seq } = room;
              for (const { cameras } of room.parts.values()) {
                if (back) cameras.changed({ type: "undo" }, before, back.turn, seq + 1, this.now());
                cameras.changed(msg, back?.turn ?? before, after, seq + 1, this.now());
              }
              // Somebody wants to look at it again.
              if (msg.type === "undo") this.waitForNext(room);
            }
            if (msg.type === "remove") {
              cause = asKnown(msg, (back?.turn ?? before!).turnIndex);
              if (cause.type === "undo") noDart = asDart(before!.turns[msg.turn]!.darts[msg.index]!);
            }
            if (op !== null && room.game) this.rememberOp(room.code, room.game.id, op);
          }
        } catch (e) {
          if (e instanceof GameError || e instanceof HubError) {
            error(e.code, e.message, msg.id);
            this.letComputerPlay(room);
            return this.tellAsides(room);
          }
          throw e;
        }
        this.gameChanged(room, { command: cause!, by: member, ...(noDart && { noDart }) });
        this.endWaitingVisit(room);
      },
      close: () => {
        if (legacy) clearInterval(legacy);
        legacy = null;
        if (!joined) return;
        const { room, member } = joined;
        const device = room.members.get(member.clientId)!;
        joined = null;
        gate?.wasIn(room.code);
        // Whatever goes wrong with the rest: this device is gone.
        this.quietly(() => this.wantsVideo(room, member.clientId, false));
        room.members.delete(member.clientId);
        this.canMeasureBull(room, member.clientId, false);
        if (member.board === OTHER_HOME) {
          this.quietly(() => this.matches!.seen(room.code));
          this.tellHome(room.code);
        }
        if (canAnswer(device)) {
          room.thereAt.set(device.member.board, this.now());
          this.lookWhoAnswersLater(room);
        }
        room.parts.get(member.board)?.cameras.left(member.clientId);
        // It still has them, and sends them again.
        room.held = room.held.filter((c) => c.by !== member.clientId);
        if (room.members.size === 0) {
          // With nobody there it stops. Who comes back finds the game where it was.
          clearTimeout(room.computer?.timer);
          clearTimeout(room.bull?.timer);
          if (room.bull || room.setup) this.quietly(() => this.store.leaveBull(room.code));
          clearTimeout(room.fullTurn?.timer);
          clearTimeout(room.asking);
          return void this.rooms.delete(room.code);
        }
        this.quietly(() => this.broadcastMembers(room));
        this.quietly(() => this.letBullGoOn(room));
        this.quietly(() => this.endWaitingVisit(room));
        this.quietly(() => this.letComputerPlay(room));
        this.quietly(() => this.tellAsides(room));
      },
    };
    return session;
  }

  /**
   * The turn that this is for, when that is one at the sender's own board that hasn't begun: see HeldCommand. Null for
   * everything else, also when it is for a leg that never was.
   */
  private turnAhead(room: Room, { board, clientId }: Member, msg: GameCommand): number | null {
    const { game } = room;
    if (!game || !this.boardsOf(room) || !isQueueable(msg) || msg.expect?.game !== game.id) return null;
    const s = gameState(game.log);
    const { players } = s.log.config;
    if (room.held.filter((c) => c.by === clientId).length >= MAX_HELD) return null;
    const ahead = msg.expect.turn - s.turnIndex;
    const isHere = (turns: number) => boardOf(s.log.config, (s.currentPlayer + turns) % players.length) === board;
    if (ahead > 0) {
      const { neverWas } = room;
      if (neverWas?.game === game.id && msg.expect.turn <= neverWas.turn) return null;
      // These are darts of an earlier turn that come out, unless that camera saw some for the turn itself.
      const { turn } = msg.expect;
      const isOld = msg.type === "takeout" && msg.view && !isTap(msg);
      if (isOld && !room.held.some((c) => c.by === clientId && c.turn === turn && c.type === "throw")) return null;
      return ahead < players.length && isHere(ahead) ? turn : null;
    }
    // A camera saw a dart when the turn of the other home was as good as over, or after they took it back.
    const wasOver = room.reached?.game === game.id && room.reached.turn > s.turnIndex;
    if (msg.type !== "throw" || !msg.view || isTap(msg) || ahead < 0 || isHere(0) || !isHere(1)) return null;
    // Or it was, and they took a dart back in time: then the ones after the first are for the same turn as that one.
    const isFirst = !room.held.some((c) => c.board === board && c.turn === s.turnIndex + 1);
    if (!this.goesOver(room, s) && !wasOver && isFirst) return null;
    return this.partOf(room, board).cameras.mayBeFromBefore(msg.dart, s) ? null : s.turnIndex + 1;
  }

  /**
   * Whether a camera saw this dart in the last moment of a full turn at the other board, and it only comes in now that the
   * one here has begun. A moment sooner it would have waited for this turn.
   */
  private isForTheNext(room: Room, { board }: Member, msg: GameCommand): boolean {
    const { game } = room;
    if (msg.type !== "throw" || !msg.view || isTap(msg) || !game || msg.expect?.game !== game.id) return false;
    const { turnIndex, log } = gameState(game.log);
    if (msg.expect.turn !== turnIndex - 1) return false;
    const before = gameState({ ...log, turns: log.turns.slice(0, -1) });
    // With fewer darts that phone didn't know yet that the turn was full: then it was thrown in the middle of it.
    const isFull = this.goesOver(room, before) && msg.expect.darts === dartsIn(before.log.turns.at(-1)!);
    return isFull && !this.partOf(room, board).cameras.mayBeFromBefore(msg.dart, before);
  }

  /**
   * A camera saw the darts at this board come out before their turn began. So those that only cameras saw don't count,
   * unless their Next is there too: then it is a turn that was played.
   */
  private dropSeen(room: Room, board: number | undefined): void {
    const isPlayed = (turn: number) =>
      room.held.some((c) => c.board === board && c.turn === turn && c.type === "takeout");
    const gone = room.held.filter((c) => c.board === board && c.isSeen && !isPlayed(c.turn));
    room.held = room.held.filter((c) => !gone.includes(c));
    for (const c of gone) c.drop(true);
  }

  /** What is for a turn that won't come any more. */
  private dropGone(room: Room): void {
    const s = room.game && gameState(room.game.log);
    const isGone = (c: HeldCommand) =>
      c.game !== room.game?.id || !s || s.legWinner !== null || c.leg !== s.leg || c.turn < s.turnIndex;
    const gone = room.held.filter(isGone);
    room.held = room.held.filter((c) => !gone.includes(c));
    for (const c of gone) c.drop();
  }

  /** What is for the turn that is on now. */
  private doHeld(room: Room): void {
    const now = room.game && gameState(room.game.log).turnIndex;
    const next = room.held.find((c) => c.turn === now);
    if (!next) return;
    room.held = room.held.filter((c) => c !== next);
    next.run();
    this.doHeld(room);
  }

  /** What is held for the next turn that has something, for the screens. Two cameras can have seen the same dart. */
  private heldNow(room: Room): Extract<ServerMessage, { type: "state" }>["held"] {
    const now = room.game && gameState(room.game.log).turnIndex;
    const ahead = room.held.filter((c) => c.turn > now!);
    if (ahead.length === 0) return undefined;
    const turn = Math.min(...ahead.map((c) => c.turn));
    const inIt = ahead.filter((c) => c.turn === turn);
    const darts = (by: string) => inIt.filter((c) => c.by === by && c.type === "throw").length;
    return {
      turn,
      darts: Math.max(...inIt.map((c) => darts(c.by))),
      ...(inIt.some((c) => c.type !== "throw") && { complete: true }),
    };
  }

  /**
   * Pages opened before protocol 1 keep running their old code until reloaded, and only understand v0
   * messages. Closing their socket makes them show "Reconnecting" over stale scores, so instead they get
   * a v0 welcome and an empty game (their lobby, without the old scores), then the reload notice now and
   * every few seconds, which keeps their error banner up. They are not room members and get no broadcasts.
   */
  private legacyHello(raw: string, conn: Connection, notice: () => void): ReturnType<typeof setInterval> {
    const hello = JSON.parse(raw) as { room?: unknown; role?: unknown };
    const role = RoleSchema.safeParse(hello.role);
    conn.send({
      type: "welcome",
      protocol: 0,
      room: typeof hello.room === "string" ? hello.room.toUpperCase() : "",
      clientId: this.ids.client(),
      role: role.success ? role.data : "scoreboard",
    });
    conn.send({ type: "state", seq: this.now(), game: null });
    notice();
    return setInterval(notice, this.legacyNoticeMs);
  }

  private opApplied(game: string, op: string): boolean {
    const known = this.opGames.get(op);
    return known?.game === game && !known.late;
  }

  private rememberOp(room: string, game: string, op: string, late = false): void {
    const list = this.ops.get(game) ?? [];
    list.push(op);
    this.opGames.set(op, { room, game, ...(late && { late }) });
    if (list.length > OPS_PER_GAME) this.forgetOp(list.shift()!, game);
    // Re-inserting keeps the map in order of use, so the oldest game is dropped first.
    this.ops.delete(game);
    this.ops.set(game, list);
    if (this.ops.size > GAMES_WITH_OPS) {
      const [oldest, oldOps] = this.ops.entries().next().value!;
      this.ops.delete(oldest);
      for (const o of oldOps) this.forgetOp(o, oldest);
    }
  }

  private forgetOp(op: string, game: string): void {
    if (this.opGames.get(op)?.game === game) this.opGames.delete(op);
  }

  /**
   * Every member's commands draw on one budget per room, so a full room cannot flood the server. In a match between two
   * homes each board has its own. `keep`: how much of it has to be left.
   */
  private roomAllows(room: Room, board: number | undefined, keep = 0): boolean {
    const t = this.now();
    const part = this.partOf(room, board);
    part.tokens = Math.min(this.roomBurst, part.tokens + ((t - part.refilledAt) / 1000) * this.roomPerSecond);
    part.refilledAt = t;
    if (part.tokens < 1 + keep) return false;
    part.tokens -= 1;
    return true;
  }

  private partOf(room: Room, board: number | undefined): Part {
    let part = room.parts.get(board);
    if (!part) {
      part = { cameras: new CameraVisits(board), tokens: this.roomBurst, refilledAt: this.now() };
      room.parts.set(board, part);
    }
    return part;
  }

  /** The board where the player throws who is up, or undefined when there is only one. */
  private boardUp(room: Room): number | undefined {
    if (!room.game || !this.boardsOf(room)) return undefined;
    const { log, currentPlayer } = gameState(room.game.log);
    return boardOf(log.config, currentPlayer);
  }

  /** The cameras at that board. */
  private camerasUp(room: Room): CameraVisits {
    return this.partOf(room, this.boardUp(room)).cameras;
  }

  /** Whether the other board is up. A device without a board is always elsewhere in a match between two homes. */
  private isElsewhere(room: Room, board: number | undefined): boolean {
    return room.game !== null && this.boardUp(room) !== board;
  }

  /** Whether the player after this one throws at this board. */
  private isUpNext(room: Room, board: number | undefined): boolean {
    if (!room.game || !this.boardsOf(room)) return true;
    const { log, currentPlayer } = gameState(room.game.log);
    return boardOf(log.config, (currentPlayer + 1) % log.config.players.length) === board;
  }

  private room(code: string): Room {
    let room = this.rooms.get(code);
    if (!room) {
      const g = this.store.currentGame(code);
      const before = this.store.currentBull(code);
      if (before && this.now() - before.seenAt >= BULL_MS.alone) this.store.dropBull(code);
      // Seeded from the clock so seq keeps increasing when a room is reloaded from the database.
      room = {
        code,
        members: new Map(),
        game: g ? { id: g.id, log: g.log } : null,
        ...this.savedBull(code),
        eyes: new Map(),
        parts: new Map(),
        thereAt: new Map(),
        openedAt: this.now(),
        held: [],
        seq: this.now(),
        visitSince: this.now(),
        toldTest: false,
        videos: new Map(),
        toldVideos: new Map(),
      };
      this.rooms.set(code, room);
      this.noteReached(room);
    }
    return room;
  }

  /**
   * Takes the game from the database when that is another one than in memory, and tells everyone. While an update is going
   * on two servers run, and some devices can still play on the other one. Returns whether it was another one.
   */
  private refresh(room: Room): boolean {
    const saved = this.store.currentGame(room.code);
    const { bull, setup } = this.savedBull(room.code);
    const same =
      saved?.id === room.game?.id &&
      (!saved || !room.game || JSON.stringify(saved.log.turns) === JSON.stringify(room.game.log.turns)) &&
      bull?.id === room.bull?.id &&
      bull?.saved === room.bull?.saved &&
      setup?.saved === room.setup?.saved;
    if (same) return false;
    clearTimeout(room.bull?.timer);
    Object.assign(room, { bull, setup });
    room.game = saved ? { id: saved.id, log: saved.log } : null;
    // As after a restart: what the cameras saw was about the game as this server knew it.
    for (const [board, part] of room.parts) part.cameras = new CameraVisits(board);
    this.gameChanged(room);
    return true;
  }

  /**
   * In a match between two homes people only score for their own board, and only take back what is theirs. Throws when this
   * isn't. Both homes can start and end a game, and start the next leg, but have to say after which game or turn: they can
   * press at the same moment.
   */
  private refuseOtherBoard(room: Room, { board }: Member, cmd: GameCommand): void {
    if (!this.boardsOf(room)) return;
    if (board === undefined) throw new HubError("forbidden", "This device isn't at a board yet");
    if (cmd.type === "game.start" || cmd.type === "game.abandon") {
      if (cmd.follows === undefined) throw moved();
      return;
    }
    if (!room.game) return;
    const s = gameState(room.game.log);
    const isOwn = (turn: number) => boardOf(s.log.config, s.turns[turn]?.player ?? -1) === board;
    const othersThrow = (expect: { turn: number } | undefined) =>
      expect && expect.turn !== s.turnIndex ? moved() : new GameError("turn-closed", OTHERS_THROW);
    switch (cmd.type) {
      case "takeout":
        if (s.legWinner !== null && !cmd.expect) throw moved();
        if (s.legWinner === null && !isOwn(s.turnIndex)) throw othersThrow(cmd.expect);
        return;
      case "throw":
      case "visit":
        if (!isOwn(s.turnIndex)) throw othersThrow(cmd.expect);
        return;
      case "correct":
      case "remove":
        if (s.turns[cmd.turn] && !isOwn(cmd.turn))
          throw new GameError("no-such-dart", "Only the other home can change that dart");
        if (cmd.takes === undefined && takenBy(room.game, cmd) > 0) throw changedJustNow();
        return;
      case "undo": {
        if (cmd.seen && wentOn(room.game, cmd.seen)) throw moved();
        // Without a dart in the turn that is on, it takes back the end of the one before.
        const isEmpty = dartsIn(s.log.turns[s.turnIndex]!) === 0;
        const last = s.turns.findLast((t) => (t.turn < s.turnIndex || !isEmpty) && !isComputer(s.log.config, t.player));
        if (last && !isOwn(last.turn)) throw new GameError("nothing-to-undo", "The other home has thrown since");
        // Meant for a dart of the other home, which that one took back itself just now.
        if (cmd.seen && cmd.seen.darts > 0 && !isOwn(cmd.seen.turn)) throw moved();
        return;
      }
    }
  }

  /** Whether a Next is for a turn at this board that has gone over to the other one: it did so just before by itself. */
  private isOverAlready(room: Room, { board }: Member, { expect }: Extract<GameCommand, { type: "takeout" }>): boolean {
    if (!room.game || !this.boardsOf(room) || expect?.game !== room.game.id) return false;
    const { log, turns, turnIndex } = gameState(room.game.log);
    const at = (turn: number) => boardOf(log.config, turns[turn]?.player ?? -1);
    return expect.turn < turnIndex && at(expect.turn) === board && at(expect.turn + 1) !== board;
  }

  /** Whether the other board is up after this turn, and the turn is full or a bust. After a leg somebody presses Next leg. */
  private goesOver(room: Room, s: GameState): boolean {
    if (!this.boardsOf(room) || !s.turnClosed || s.legWinner !== null) return false;
    const { config } = s.log;
    return boardOf(config, (s.currentPlayer + 1) % config.players.length) !== boardOf(config, s.currentPlayer);
  }

  /**
   * The last turn went over by itself, and with this change it isn't full any more, or no bust. So it goes on, as long as
   * nobody has thrown since. Null when the change does nothing like that.
   */
  private givesBack(
    room: Room,
    cmd: Extract<GameCommand, { type: "correct" | "remove" }>,
  ): { turn: GameState; log: GameLog } | null {
    const s = room.game && gameState(room.game.log);
    if (!s || !this.boardsOf(room)) return null;
    const turn = gameState(undo(s.log));
    if (!this.goesOver(room, turn)) return null;
    const log = changeDart(turn.log, cmd);
    return gameState(log).turnClosed ? null : { turn, log };
  }

  /** The turn that is on, when it is one that would go over by itself. */
  private fullTurn(room: Room): string | null {
    const s = room.game && gameState(room.game.log);
    if (!s || !this.goesOver(room, s)) return null;
    const { turn, darts, entered } = s.turns.at(-1)!;
    return JSON.stringify([room.game!.id, turn, entered ?? darts.map((d) => d.segment)]);
  }

  private waitForNext(room: Room): void {
    const is = this.fullTurn(room);
    clearTimeout(room.fullTurn?.timer);
    room.fullTurn = is === null ? undefined : { is };
  }

  /** Sets the timer for a full turn, if it is one. Calling it once too often does no harm. */
  private letFullTurnEnd(room: Room): void {
    const is = this.fullTurn(room);
    if (is === (room.fullTurn?.is ?? null)) return;
    clearTimeout(room.fullTurn?.timer);
    if (is === null) return void (room.fullTurn = undefined);
    const fullTurn: FullTurn = { is };
    room.fullTurn = fullTurn;
    const endIn = (ms: number) => {
      fullTurn.timer = setTimeout(() => {
        const isDone = this.quietly(() => {
          // It can have been saved before something else failed. Then the turn that is on now isn't this one.
          if (room.fullTurn === fullTurn && this.fullTurn(room) === is) this.endFullTurn(room);
        });
        if (!isDone) endIn(TRY_AGAIN_MS);
      }, ms);
      fullTurn.timer.unref();
    };
    endIn(FULL_TURN_MS);
  }

  private endFullTurn(room: Room): void {
    const game = room.game!;
    const before = gameState(game.log);
    try {
      this.save(room, game, this.nextTurn(game.log));
    } catch (e) {
      // As for the computer: the game can't take another turn, or another server was first.
      if (e instanceof HubError) return;
      throw e;
    }
    // As with a Next: the darts can still be in the board.
    for (const { cameras } of room.parts.values())
      cameras.changed({ type: "takeout" }, before, gameState(game.log), room.seq + 1, this.now());
    this.gameChanged(room);
  }

  /** Validates and saves a command, and only then changes the room, so memory never runs ahead of the database. */
  private apply(room: Room, cmd: GameCommand): void {
    // Both leave the game that is on: only when that is the one on the screen of who asks.
    if (cmd.type === "game.start" || cmd.type === "game.abandon") {
      if (this.refresh(room)) throw moved();
      if (cmd.follows !== undefined && cmd.follows !== (room.game?.id ?? null)) throw moved();
    }
    if (cmd.type === "game.start") {
      // A page that doesn't know about matches stays here. The other ones are in the room of the match.
      if (this.awayAt(room)) throw new HubError("forbidden", "This room is playing from two homes. Reload this page.");
      const boards = this.boardsOf(room);
      const isMatch = boards !== null;
      if (cmd.config.boards && !isMatch) throw new GameError("invalid-config", "This room has one board");
      if (cmd.config.boards?.some((at) => boards?.find((b) => b.board === at)?.name === ""))
        throw new GameError("invalid-config", "Nobody has joined at the other board yet");
      // A page that doesn't know about boards: nobody can say who throws where.
      if (!cmd.config.boards && isMatch) throw new GameError("invalid-config", "Reload this page to start a game");
      const abandon = room.game && !gameState(room.game.log).finished ? room.game.id : null;
      const isDone = () => void (room.setup = null);
      if ("bull" in cmd.config && cmd.config.bull) {
        const log = newBull(cmd.config);
        const id = this.ids.game();
        const saved = this.store.startBull(room.code, id, log, abandon);
        room.game = null;
        room.bull = { id, log, saved, cameras: new BullCameras(), since: this.now() };
        return isDone();
      }
      const log = newGame(this.dealt(room, cmd.config));
      const id = this.ids.game();
      this.store.startGame(room.code, id, log, abandon);
      room.game = { id, log };
      return isDone();
    }
    const game = room.game;
    if (!game) throw new HubError("no-game", "No game in progress; start one first");
    if (cmd.type === "game.abandon") {
      this.store.dismissGame(room.code, game.id, !gameState(game.log).finished);
      room.game = null;
      return;
    }
    if (isQueueable(cmd) && cmd.expect) {
      // A command made offline (or while another device was quicker) only applies where it was meant to go.
      const s = gameState(game.log);
      const darts = dartsIn(s.log.turns[s.turnIndex]!);
      // Made on top of a command that was not applied (refused, or lost): its position may fit by chance.
      const afterMissing = cmd.expect.after !== undefined && !this.opApplied(game.id, cmd.expect.after);
      if (
        afterMissing ||
        cmd.expect.game !== game.id ||
        cmd.expect.turn !== s.turnIndex ||
        cmd.expect.darts !== darts
      ) {
        throw moved();
      }
    }
    // Nobody throws for the computer or ends its turn. After a leg that it won, a person starts the next one.
    const refuseInComputersTurn = () => {
      if (this.computerIsUp(room) && gameState(game.log).legWinner === null)
        throw new GameError("turn-closed", COMPUTER_THROWS);
    };
    let log: GameLog;
    switch (cmd.type) {
      case "throw":
        refuseInComputersTurn();
        log = throwDart(game.log, cmd.dart);
        break;
      case "visit":
        refuseInComputersTurn();
        log = enterVisit(game.log, cmd.visit);
        break;
      case "takeout":
        // Too long comes first: then the computer can't go on either, and people should know why.
        log = this.nextTurn(game.log, refuseInComputersTurn);
        break;
      case "correct":
      case "remove":
        if (!isStillThere(game, cmd)) throw changedJustNow();
        if (cmd.takesNone && takenBy(game, cmd) > 0) throw changedJustNow();
        if (cmd.takes !== undefined && takenBy(game, cmd) !== cmd.takes) throw changedJustNow();
        log = this.givesBack(room, cmd)?.log ?? changeDart(game.log, cmd);
        break;
      case "undo":
        if (cmd.seen && wentOn(game, cmd.seen)) throw moved();
        log = undo(game.log);
        break;
    }
    this.save(room, game, log);
  }

  /**
   * In weakest doubles everybody gets their own, from what they threw here before. They are saved with the game, so that
   * all screens have the same, and nothing that happens later changes them. Without the figures all doubles are as likely.
   */
  private dealt(room: Room, config: GameConfig): GameConfig {
    if (config.kind !== "practice" || config.game !== "doubles") return config;
    const before = (name: string) => {
      let records: DoubleRecords = {};
      this.quietly(() => (records = this.doublesOf?.(room.code, name) ?? {}));
      return records;
    };
    const deals = config.players.map((name) => dealDoubles(before(name), randomBytes(4).readUInt32LE()));
    return { ...config, deals };
  }

  /** What the database has. The cameras can have missed something since, or before a restart, once there are darts. */
  private savedBull(code: string): Pick<Room, "bull" | "setup"> {
    const row = this.store.currentBull(code);
    if (!row) return { bull: null, setup: null };
    const { id, saved } = row;
    if (row.log.stopped) return { bull: null, setup: { config: row.log.config, saved } };
    const log = isThrowing(row.log) && row.log.darts.length > 0 ? bullByHand(row.log) : row.log;
    return { bull: { id, log, saved, cameras: new BullCameras(), since: this.now() }, setup: null };
  }

  private canMeasureBull(room: Room, camera: string, sees: boolean): void {
    const before = room.eyes.get(camera);
    if (sees || before?.sees) room.eyes.set(camera, { sees, at: this.now() });
  }

  /** Until when a camera measures, as far as anyone knows now. */
  private bullSeenUntil(room: Room): number {
    const ends = [...room.eyes].map(([camera, { sees, at }]) => {
      const end = at + (sees ? STATUS_STALE_MS : BULL_MS.away);
      if (end <= this.now()) room.eyes.delete(camera);
      return end;
    });
    return Math.max(-Infinity, ...ends);
  }

  private measuresBull(room: Room): boolean {
    return (
      room.bull !== null &&
      canMeasure(room.bull.log) &&
      this.now() < this.bullSeenUntil(room) &&
      !this.isTestEvening(room)
    );
  }

  /**
   * No camera has seen the board for a while, in a round with darts: then nobody knows what they missed. Before a camera
   * says that it is back, because the timer can be a moment late.
   */
  private leaveBullToPeople(room: Room): void {
    const { bull } = room;
    if (!bull || !isThrowing(bull.log) || bull.log.darts.length === 0 || bull.log.byHand) return;
    if (this.measuresBull(room)) return;
    try {
      this.saveBull(room, bull, bullByHand(bull.log));
    } catch (e) {
      // Another server was first, and everyone has heard what it made of it.
      if (e instanceof HubError) return;
      throw e;
    }
    this.gameChanged(room);
  }

  /** For the screens. */
  private bullNow(room: Room): Bull | undefined {
    if (!room.bull) return undefined;
    const { id, log } = room.bull;
    const { config, round, throwers, darts, clears, asks, starts, measured } = log;
    const measures = this.measuresBull(room);
    const isOn = isThrowing(log);
    const up = measures && isOn && !clears ? throwers[darts.length] : undefined;
    return {
      ...{ id, round, throwers, measures },
      // Every config came in through the schema.
      config: config as Bull["config"],
      distances: isOn && !measures ? config.players.map(() => null) : bullDistances(log),
      ...(up !== undefined && { up }),
      ...(clears && { clears }),
      ...(asks && { asks }),
      ...(starts !== undefined && { starts }),
      ...(measured && { measured }),
    };
  }

  private tellBull(room: Room): void {
    if (room.bull && JSON.stringify(this.bullNow(room)) !== room.bull.told) this.gameChanged(room);
  }

  /** As with a game: refused when another server saved something else since. */
  private saveBull(room: Room, bull: BullNow, log: BullLog): void {
    const saved = this.store.updateBull(room.code, bull.id, bull.saved, log);
    if (saved === null) {
      this.refresh(room);
      throw moved();
    }
    if (log.starts !== undefined && log.starts !== bull.log.starts) bull.since = this.now();
    if (log.round !== bull.log.round) bull.cameras.newRound();
    Object.assign(bull, { log, saved });
  }

  /** Somebody said it: the names on the screens are buttons. */
  private sayBull(room: Room, { bull: id, round, does, player }: Extract<ClientMessage, { type: "bull" }>): void {
    const { bull } = room;
    if (!bull || bull.id !== id || bull.log.round !== round) throw moved();
    const { log } = bull;
    if (does === "starts") {
      this.saveBull(room, bull, bullStarts(log, player ?? -1));
      // Also when it is the same one again.
      bull.since = this.now();
    } else if (does === "setup") {
      this.saveBull(room, bull, bullStopped(log));
      clearTimeout(bull.timer);
      room.bull = null;
      room.setup = { config: log.config, saved: bull.saved };
    } else if (does === "again") {
      if (!log.asks) throw moved();
      this.nextBullRound(room, bull, bullAgain(log, log.asks, "close"));
    } else {
      // Pressed just before somebody else said who starts, a Skip would change that.
      if ((does === "skip") !== (log.starts === undefined)) throw moved();
      if (does === "skip") this.saveBull(room, bull, bullStarts(log, 0));
      return this.beginAfterBull(room, bull);
    }
    this.gameChanged(room);
  }

  /** When somebody was quick, the darts are out already. */
  private nextBullRound(room: Room, bull: BullNow, next: BullLog): void {
    this.saveBull(room, bull, bull.cameras.isEmpty ? bullIsClear(next) : next);
  }

  /** What a camera saw while people throw for the bull. */
  private seesBull(room: Room, cmd: Report, member: string): void {
    const bull = room.bull!;
    const { log, cameras } = bull;
    const { view } = cmd;
    const now = this.now();
    if (!view) return;
    const queued = view.seq !== undefined && view.seq < (room.members.get(member)?.joined ?? 0);
    const othersWatching = [...room.eyes].some(([id, e]) => id !== member && e.sees && now - e.at <= STATUS_STALE_MS);
    if (cmd.type === "takeout") {
      // It can be about an earlier round, but the board is empty now.
      if (queued) return;
      cameras.tookOut(othersWatching);
      if (!log.clears) return this.letBullGoOn(room);
      this.saveBull(room, bull, bullIsClear(log));
      return this.gameChanged(room);
    }
    const { x, y } = cmd.dart;
    if (x === undefined || y === undefined || cmd.expect?.turn !== log.round) return;
    const sighting = { ...cmd.dart, at: now, ...(queued && { queued }) };
    if (cameras.isOld(view.id, view.visit, sighting)) return;
    if (this.partOf(room, undefined).cameras.isFromLastGame(view.id, view.visit, sighting)) return;
    const { throwers } = log;
    const how = {
      ...{ othersWatching, visit: view.visit, named: true },
      ...(view.dart !== undefined && { dart: view.dart }),
    };
    const canCount = !log.asks && (log.starts === undefined || log.measured) && this.measuresBull(room);
    // It is in the board when the game begins, and then it is no dart of that.
    if (!canCount) return void cameras.saw(view.id, sighting, how);
    const isClear = cameras.saw(view.id, sighting, how);
    let next: BullLog;
    // Or somebody threw before the darts of the last round were out.
    if (log.clears || (log.starts === undefined && !isClear)) next = bullByHand(log);
    else if (log.starts === undefined) next = { ...log, darts: cameras.darts(throwers.length) };
    else if (cameras.hasMore(throwers.length)) next = bullAsks(log, throwers);
    else return;
    if (JSON.stringify(next) === JSON.stringify(log)) return this.letBullGoOn(room);
    try {
      this.saveBull(room, bull, next);
    } catch (e) {
      // The camera sends it again, and then it would be another dart.
      bull.log = bullByHand(log);
      if (e instanceof HubError) return;
      throw e;
    }
    this.gameChanged(room);
  }

  /** What follows by itself, and when. */
  private bullNext(room: Room, bull: BullNow): { at: number; run: () => void } | null {
    const { log, cameras, since } = bull;
    if (log.starts !== undefined) {
      const isRead = !log.measured || cameras.isEmpty;
      return { at: since + (isRead ? BULL_MS.read : BULL_MS.dartsOut), run: () => this.beginAfterBull(room, bull) };
    }
    if (!isThrowing(log) || log.byHand) return null;
    const until = this.bullSeenUntil(room);
    const leave = () => this.leaveBullToPeople(room);
    if (log.darts.length > 0 && !this.measuresBull(room)) return { at: 0, run: leave };
    if (log.darts.length === log.throwers.length && cameras.settledAt < until) {
      return {
        at: cameras.settledAt,
        run: () => {
          const next = decideBull(log, cameras.hasMore(log.throwers.length));
          if (next.round === log.round) this.saveBull(room, bull, next);
          else this.nextBullRound(room, bull, next);
          this.gameChanged(room);
        },
      };
    }
    if (until <= this.now()) return null;
    return { at: until, run: log.darts.length > 0 ? leave : () => this.tellBull(room) };
  }

  /** Sets the timer for that. Call it after everything that can change it: once too often does no harm. */
  private letBullGoOn(room: Room): void {
    const { bull } = room;
    if (!bull) return;
    clearTimeout(bull.timer);
    const next = this.bullNext(room, bull);
    if (!next) return;
    const later = (run: () => void, ms: number) => {
      bull.timer = setTimeout(
        () => {
          if (this.rooms.get(room.code) !== room || room.bull !== bull) return;
          const isDone = this.quietly(() => {
            try {
              run();
            } catch (e) {
              // Another server was first, and everyone has heard what it made of it.
              if (!(e instanceof HubError)) throw e;
            }
            if (room.bull === bull) this.letBullGoOn(room);
          });
          if (!isDone) later(() => undefined, TRY_AGAIN_MS);
        },
        Math.max(0, ms),
      );
      bull.timer.unref();
    };
    later(next.run, next.at - this.now());
  }

  /** The usual game, with whoever was closest first. */
  private beginAfterBull(room: Room, bull: BullNow): void {
    const log = newGame(gameAfterBull(bull.log, bull.log.starts!));
    const id = this.ids.game();
    // As for any new game: it may be one of a test.
    const test = this.isTestEvening(room, false);
    if (!this.store.endBull(room.code, bull.id, bull.saved, id, log)) {
      this.refresh(room);
      throw moved();
    }
    clearTimeout(bull.timer);
    room.bull = null;
    room.game = { id, log };
    for (const { cameras } of room.parts.values()) cameras.newGame(this.now(), bull.cameras.inBoard);
    if (test) this.tests!.gameStarted(id);
    this.gameChanged(room);
  }

  /** A takeout, unless the leg or the game gets too long. `isAllowed` throws if it isn't for another reason. */
  private nextTurn(log: GameLog, isAllowed: () => void = () => undefined): GameLog {
    if (log.turns.length >= this.maxGameTurns) {
      throw new HubError("game-too-long", `A game can have at most ${this.maxGameTurns} turns`);
    }
    const s = gameState(log);
    // A takeout after a won leg starts the next leg, which gets its own allowance.
    const legTurns = s.turns.filter((t) => t.leg === s.leg).length;
    const max = this.maxTurns ?? maxTurnsPerLeg(log.config.players.length);
    if (s.legWinner === null && legTurns >= max) {
      throw new HubError("game-too-long", `A leg can have at most ${max} turns`);
    }
    isAllowed();
    return takeout(log);
  }

  private computerIsUp(room: Room): boolean {
    const s = room.game && gameState(room.game.log);
    return s !== null && !s.finished && isComputer(s.log.config, s.currentPlayer);
  }

  /** The computer's turn, when it hasn't begun because a camera still sees the darts of the turn before. */
  private waitsForDarts(room: Room): number | undefined {
    const { game, computer } = room;
    if (!game || !computer || computer.dartsAreOut || !this.computerIsUp(room)) return undefined;
    const { turnIndex, log } = gameState(game.log);
    if (computer.game !== game.id || computer.turn !== turnIndex || dartsIn(log.turns[turnIndex]!) > 0)
      return undefined;
    const now = this.now();
    if (now - computer.since >= COMPUTER_MS.dartsOut) return undefined;
    return this.camerasUp(room).dartsLeftIn(turnIndex - 1, game.id, now) ? turnIndex : undefined;
  }

  /** Whether a person's Next says that the darts are out for which the computer waits. */
  private isForWaiting(room: Room, { expect }: Extract<GameCommand, { type: "takeout" }>): boolean {
    const turn = this.waitsForDarts(room);
    return turn !== undefined && (!expect || (expect.game === room.game!.id && expect.turn === turn));
  }

  /**
   * Sets the timer for what the computer does next, if anything. Call it after everything that can change that: it leaves
   * a timer alone that is still for the same dart, so calling it once too often does no harm.
   */
  private letComputerPlay(room: Room): void {
    const step = room.game && computerStep(gameState(room.game.log), room.game.id);
    if (!room.game || step === null) {
      clearTimeout(room.computer?.timer);
      room.computer = undefined;
      return;
    }
    const { id: game, log } = room.game;
    const { turnIndex: turn, log: now } = gameState(log);
    const thrown = dartsIn(now.turns[turn]!);
    if (room.computer?.game !== game || room.computer.turn !== turn) {
      clearTimeout(room.computer?.timer);
      room.computer = { game, turn, since: this.now() };
    }
    const { computer } = room;
    const waits = this.waitsForDarts(room) !== undefined;
    const timerFor = `${thrown} ${step === "next" ? "next" : waits ? "waits" : "throws"}`;
    if (computer.timerFor === timerFor) return;
    computer.timerFor = timerFor;
    clearTimeout(computer.timer);
    const ms = waits
      ? computer.since + COMPUTER_MS.dartsOut - this.now()
      : COMPUTER_MS[step === "next" ? "last" : thrown === 0 ? "first" : "between"];
    computer.timer = setTimeout(() => {
      if (this.rooms.get(room.code) !== room || room.computer !== computer || computer.timerFor !== timerFor) return;
      delete computer.timerFor;
      const isDone = this.quietly(() => (waits ? this.stopWaiting(room) : this.computerPlays(room)));
      if (!isDone) this.letComputerTryAgain(room);
    }, ms);
    computer.timer.unref();
  }

  /** When something happens in the room it goes on sooner. */
  private letComputerTryAgain(room: Room): void {
    const { computer } = room;
    if (!computer) return;
    computer.timer = setTimeout(() => {
      if (!this.quietly(() => this.letComputerPlay(room))) this.letComputerTryAgain(room);
    }, TRY_AGAIN_MS);
    computer.timer.unref();
  }

  private stopWaiting(room: Room): void {
    this.letComputerPlay(room);
    this.tellAsides(room);
  }

  /** One dart of the computer, or the end of its turn. */
  private computerPlays(room: Room): void {
    const { game } = room;
    const step = game && computerStep(gameState(game.log), game.id);
    if (!game || step === null) return;
    try {
      this.save(room, game, step === "next" ? this.nextTurn(game.log) : throwDart(game.log, step));
    } catch (e) {
      // It can't take another turn (see maxTurns); someone gets that error at Next. Or another server was first, because of
      // an update, and it goes on from there (see save).
      if (e instanceof HubError) return;
      throw e;
    }
    this.gameChanged(room);
  }

  /** Refused, with the game as it is now for everyone, when another server saved it since. */
  private save(room: Room, game: { id: string; log: GameLog }, log: GameLog): void {
    const s = gameState(log);
    if (!this.store.updateGame(game.id, game.log.turns, log.turns, s.finished ? "finished" : "active", s.winner)) {
      this.refresh(room);
      throw moved();
    }
    game.log = log;
  }

  /**
   * A dart or takeout a camera saw. Several cameras can watch the same board, so a dart may be one that is
   * already counted. Returns the command that describes the change, if the game changed, and what to answer
   * when the camera's own command isn't that. `unsure`: whether what the camera queued behind this can still be trusted;
   * not after one that came too late, unless that was only because of what a person did.
   */
  private applyReport(
    room: Room,
    cmd: Report,
    member: string,
    /** When it saw that. */
    at = this.now(),
  ): { cause?: Cause; result?: "merged" | "held" | "late"; waits?: boolean; unsure?: boolean } {
    const game = room.game;
    if (!game) throw new HubError("no-game", "No game in progress; start one first");
    const s = gameState(game.log);
    const { board } = room.members.get(member)!.member;
    const { cameras } = this.partOf(room, board);
    const connected = (id: string) => room.members.has(id);
    if (cmd.type === "takeout" && !cmd.view) {
      if (cameras.alreadyEnded(member, s, game.id, connected)) return { result: "late" };
      if (cameras.areNobodys && !isTap(cmd)) {
        cameras.boardIsEmpty(s.turnIndex);
        return { result: "late" };
      }
      // Also "Darts out" tapped on a camera page: it doesn't make that phone a camera that is watching, and as a
      // person's choice it never waits for one that is.
      cameras.boardIsEmpty(s.turnIndex);
      this.apply(room, cmd);
      cameras.turnEnded(s.turnIndex);
      return { cause: cmd };
    }
    const now = this.now();
    const othersWatching = cameras.othersWatching(member, game.id, now, connected);
    const { expect } = cmd;
    const joined = room.members.get(member)?.joined ?? 0;
    const seen = cmd.view?.seq;
    const queued = seen !== undefined && seen < joined;
    if (cmd.type === "takeout" && queued && !othersWatching && expect?.game === game.id && hasPeople(game.log, board)) {
      cameras.wasAway(expect.turn, s.turnIndex, seen);
    }
    const visit = cameras.visitOf(member, cmd, game.id, s.turnIndex, !othersWatching);
    // Behind a report that was refused. For a camera that was offline that may be a takeout that didn't happen, and
    // then this is about an earlier player's darts. Another camera knows better; without one, this is all there is.
    const others = [...room.members.values()].some(
      ({ member: m }) =>
        m.role === "camera" && m.board === board && m.clientId !== member && !cameras.isOff(m.clientId),
    );
    const afterMissing =
      (seen === undefined || (queued && others)) &&
      expect?.after !== undefined &&
      !this.opApplied(game.id, expect.after);
    const unsure = queued && afterMissing;
    const isCurrent = visit.turn === s.turnIndex;
    const outdated = isCurrent && cameras.isOutdated(cmd.view, s.turnIndex, joined, now);
    if (cmd.type === "takeout") {
      // The darts of an earlier turn. Whoever is up may have darts in the score that the camera never saw.
      const isEarlier = cmd.view!.over === true && !s.turnClosed;
      // Also when it comes too late to end anything: this camera no longer sees those darts.
      cameras.tookOut(cmd.view!, now, isCurrent && !unsure);
      // Not this player's darts, perhaps. The other camera sees the real takeout itself.
      if (unsure) return { result: "late", unsure };
      const due = cameras.takeoutDue(s, game.id, now);
      if (due || !isCurrent || !othersWatching)
        cameras.boardIsEmpty(isEarlier ? Math.min(visit.turn, s.turnIndex - 1) : visit.turn);
      if (outdated && !s.turnClosed && cameras.hasTurnedAway(visit.camera)) {
        // The dart that wasn't added would become a miss, and the next player would be up.
        cameras.leftToPerson(visit.camera, s.turnIndex);
        return { result: "late" };
      }
      // Without darts there is nothing to take out: they were undone, or the visit was ended by hand.
      const nothing = s.finished || isEarlier || (!s.turnClosed && dartsIn(s.log.turns[s.turnIndex]!) === 0);
      if ((nothing || !isCurrent) && hasPeople(game.log, board)) cameras.earlyOut(cmd.view!, queued);
      if (nothing && isCurrent) cameras.nothingToEnd(cmd.view!);
      if (!isCurrent || nothing) return { result: "late" };
      if (!due) {
        this.lookAgainLater(room);
        return { waits: true };
      }
      // The darts it saw are gone however many the game has by now, so `expect.darts` doesn't matter.
      this.apply(room, { type: "takeout" });
      cameras.turnEnded(s.turnIndex);
      return { cause: cmd };
    }
    const sighting = { ...cmd.dart, at, ...(queued && { queued }) };
    // From a turn of the computer, or of the other board, that is over by now.
    const thrower = expect?.game === game.id ? s.turns[expect.turn]?.player : undefined;
    if (cmd.view && !isCurrent && thrower !== undefined && !throwsAt(game.log.config, thrower, board))
      cameras.threwEarly(cmd.view, sighting, s, expect!.turn);
    // Made for the last game, so this camera knows that dart: what it sees beside it from now on is a new one.
    if (expect && expect.game !== game.id) cameras.isFromLastGame(visit.camera, visit.visit, sighting);
    if (cmd.view && !isCurrent) return { result: "late" };

    if (!cmd.view && expect && (afterMissing || expect.game !== game.id || expect.turn !== s.turnIndex)) throw moved();
    if (!cmd.view && cameras.areNobodys) throw moved();
    // Made without knowing the darts that are there now: it can be one of them, but not a new one.
    const crossed = !cmd.view && expect !== undefined && expect.darts !== dartsIn(s.log.turns[s.turnIndex]!);
    if (cmd.view && visit.isNew && cameras.isFromLastTurn(cmd.view.id, sighting, s, game.id)) {
      return { result: "late" };
    }
    if (cameras.isFromLastGame(visit.camera, visit.visit, sighting)) return { result: "late" };
    const merge = cameras.current(s);
    const open = !s.finished && !s.turnClosed;
    const { changes, outcome } = merge.report(visit.camera, sighting, {
      open,
      othersWatching,
      // It can be a dart that is in the score, but whether it is a new one, the server can't tell.
      confirmOnly: crossed || afterMissing || outdated,
      visit: visit.visit,
      named: cmd.view !== undefined,
      ...(cmd.view?.dart !== undefined && { dart: cmd.view.dart }),
    });
    if (cmd.view) cameras.sawFourth(cmd.view, asDart(cmd.dart), gameState(game.log));
    if (outdated && !unsure && outcome === "late") {
      if (open) cameras.turnAway(visit.camera);
      return { result: "late", unsure: false };
    }
    if (changes.length === 0) {
      if (cmd.view || outcome === "merged" || (open && outcome === "held")) {
        return { result: outcome === "counted" ? "merged" : outcome, ...(unsure && { unsure }) };
      }
      // A client without `view` gets the errors it knows.
      if (crossed) throw moved();
      throwDart(game.log, cmd.dart);
      return { result: "late" };
    }
    const [change] = this.saveChanges(room, game, changes);
    if (!change) return { result: "merged" };
    const dart = asDart(change.dart);
    if (change.type === "replace") {
      return { cause: { type: "correct", turn: s.turnIndex, index: change.index, dart }, result: "merged" };
    }
    return { cause: { ...cmd, dart } };
  }

  /** Saves what the cameras made of the current turn, and returns that. It can be nothing: see applyChanges. */
  private saveChanges(room: Room, game: { id: string; log: GameLog }, changes: readonly Change[]): Change[] {
    const s = gameState(game.log);
    const merge = this.camerasUp(room).current(s);
    try {
      const { log, applied } = applyChanges(game.log, s.turnIndex, changes, (i) => merge.isByPerson(i));
      if (applied.length > 0) this.save(room, game, log);
      return applied;
    } finally {
      const turn = gameState(game.log).log.turns[s.turnIndex];
      merge.align(Array.isArray(turn) ? turn : []);
    }
  }

  /** Every message is a moment to look again, but none may come: then the turn still passes on time. */
  private lookAgainLater(room: Room): void {
    clearTimeout(room.waiting);
    const until = room.game && this.camerasUp(room).waitsUntil(gameState(room.game.log), room.game.id);
    const left = (until ?? 0) - this.now();
    if (left <= 0) return;
    room.waiting = setTimeout(() => {
      if (this.rooms.get(room.code) !== room) return;
      // When that fails, the next message is a moment to look again: a camera says every 3 seconds that it is there.
      this.quietly(() => {
        this.endWaitingVisit(room);
        this.lookAgainLater(room);
      });
    }, left + 50);
    room.waiting.unref();
  }

  /** Ends an unfinished visit whose takeout was waiting for another camera, once that one no longer sees darts. */
  private endWaitingVisit(room: Room): void {
    const game = room.game;
    const due = game && this.camerasUp(room).takeoutDue(gameState(game.log), game.id, this.now());
    if (due) this.endVisit(room, room.members.get(due.member)?.member);
  }

  /** Ends the current turn for a camera's takeout that was waiting. `by`: that camera, if it is still there. */
  private endVisit(room: Room, by?: Member): void {
    if (!room.game) return;
    try {
      const { turnIndex } = gameState(room.game.log);
      const cameras = this.camerasUp(room);
      this.apply(room, { type: "takeout" });
      cameras.boardIsEmpty(turnIndex);
      cameras.turnEnded(turnIndex);
    } catch (e) {
      // The game can't take another turn (see maxTurns); someone gets that error at Next.
      if (e instanceof GameError || e instanceof HubError) return;
      throw e;
    }
    this.gameChanged(room, by && { command: { type: "takeout" }, by });
  }

  private gameChanged(room: Room, cause?: Caused): void {
    // They would drop the message, and go on with what was there before.
    for (const device of [...room.members.values()])
      if (!canShow(room, device)) {
        device.leave();
        device.conn.close(CLOSE.outdated, "another game");
      }
    room.seq++;
    this.noteReached(room);
    this.dropGone(room);
    if (room.game) this.camerasUp(room).turnIs(gameState(room.game.log).turnIndex, this.now());
    const visit = room.game ? JSON.stringify(this.visitNow(room.game)) : "";
    if (visit !== room.visit) room.visitSince = room.seq;
    room.visit = visit;
    room.toldFourth = this.fourthDart(room);
    room.toldOut = this.dartsOut(room);
    this.letComputerPlay(room);
    this.letFullTurnEnd(room);
    room.toldWaits = this.waitsForDarts(room);
    room.toldHeld = JSON.stringify(this.heldNow(room));
    room.toldBesides = JSON.stringify(this.asides(room));
    if (room.bull) room.bull.told = JSON.stringify(this.bullNow(room));
    this.letBullGoOn(room);
    this.broadcast(room, this.stateMessage(room, cause));
    if (room.game)
      this.onGame?.({
        game: room.game.id,
        turns: room.game.log.turns,
        byPerson: cause !== undefined && isByPerson(cause),
      });
    this.tellTestEvening(room);
    this.doHeld(room);
  }

  /** How far the game has been, for what comes in after somebody took a turn or a win back. */
  private noteReached(room: Room): void {
    if (!room.game) return;
    const { id: game } = room.game;
    const { turnIndex: turn, leg } = gameState(room.game.log);
    const { reached } = room;
    if (reached?.game === game && reached.leg > leg) room.neverWas = { game, turn: reached.turn };
    if (reached?.game !== game || reached.leg !== leg || reached.turn < turn) room.reached = { game, turn, leg };
  }

  /**
   * The phone that began to want it last is the one for the TV. When that one stops, no other takes over by itself, unless
   * nobody had heard of the change yet: then the one before it never stopped.
   */
  private wantsVideo(room: Room, phone: string, says: boolean): void {
    const device = room.members.get(phone)!;
    const { board } = device.member;
    // Nobody knows in which home it is.
    const isNowhere = board === undefined && this.boardsOf(room) !== null;
    const wants = says && this.video && !isNowhere && !device.isGuest;
    const begins = wants && !device.wantsVideo;
    device.wantsVideo = wants;
    if (begins) room.videos.set(board, phone);
    else if (!wants && room.videos.get(board) === phone) {
      const told = room.toldVideos.get(board);
      if (told !== undefined && room.members.get(told)?.wantsVideo) room.videos.set(board, told);
      else room.videos.delete(board);
    }
  }

  /** Null when the room is for one home. */
  private boardsOf(room: Room): ReturnType<MatchRooms["boards"]> {
    return this.matches?.boards(room.code) ?? null;
  }

  /**
   * With `video` from the same place as what the server passes on, so the two can't differ. `board`: of who gets it.
   * `isGuest`: that is the one that the first home let in there, which sees no camera picture.
   */
  private membersOf(room: Room, board?: number, isGuest = false): Member[] {
    const phone = isGuest ? undefined : room.videos.get(board);
    return [...room.members.values()].map(({ member }) => {
      // No camera counts then.
      const { counts, ...rest } = member;
      const m = counts && !room.toldTest ? member : rest;
      return m.camera && m.clientId === phone
        ? { ...m, camera: { ...m.camera, video: true } }
        : this.asSeenFrom(room, board, m);
    });
  }

  /** In a match between two homes the other one only hears which kinds of devices are there, and nothing of a camera. */
  private asSeenFrom(room: Room, board: number | undefined, m: Member): Member {
    if (!this.boardsOf(room) || (board !== undefined && m.board === board)) return m;
    return { clientId: m.clientId, role: m.role, ...(m.board !== undefined && { board: m.board }) };
  }

  /**
   * To the one device it is for: between the phone whose camera is for the TV and a screen in the same room, at the same
   * board. It holds addresses in someone's home, so it goes nowhere else: no other device, no other home, no log and no
   * database.
   */
  private passOn(room: Room, from: Member, { to, data }: Extract<ClientMessage, { type: "video.signal" }>): void {
    const target = room.members.get(to);
    const [phone, screen] = isFromCamera(data) ? [from, target?.member] : [target?.member, from];
    if (!target || !phone || screen?.role !== "scoreboard" || phone.board !== screen.board) return;
    // It shows somebody's home, and nobody there knows yet whose this device is.
    if (room.members.get(screen.clientId)!.isGuest) return;
    if (phone.clientId !== room.videos.get(phone.board)) return;
    // What waits for a device that doesn't read is in the memory of the server that runs all games.
    if ((target.conn.waiting?.() ?? 0) > VIDEO_WAITING_BYTES) return;
    target.conn.send({ type: "video.signal", from: from.clientId, data });
  }

  private offerToCount(room: Room, device: Device, msg: Extract<ClientMessage, { type: "count.offer" }>): void {
    const { member } = device;
    device.claims = undefined;
    if (msg.state === "offers") return this.claim(room, device, msg.key ?? newCountKey());
    if (msg.state === "can") member.counts = {};
    else delete member.counts;
    this.broadcastMembers(room);
  }

  /**
   * It is the computer of this key, unless another device here is that. A browser can copy what a tab keeps to a second
   * one, and a yes is for one computer. So the first one stays it for as long as it is there, and the second one becomes
   * another computer. The first one can also be this one before a reload, or before it slept.
   */
  private claim(room: Room, device: Device, key: string): void {
    const name = countName(key);
    const first = [...room.members.values()].find((d) => d !== device && d.member.counts?.name === name);
    if (!first) return this.countsAs(room, device, key);
    if (!first.conn.isThere) return this.countsAs(room, device, newCountKey());
    device.claims = key;
    first.conn.isThere((yes) =>
      this.quietly(() => {
        // It left meanwhile, or said something else.
        if (device.claims !== key || room.members.get(device.member.clientId) !== device) return;
        device.claims = undefined;
        const isIt = room.members.get(first.member.clientId) === first && first.member.counts?.name === name;
        if (isIt && yes) return this.countsAs(room, device, newCountKey());
        if (isIt) delete first.member.counts;
        // Again from the start: a third one can have come in between.
        this.claim(room, device, key);
      }),
    );
  }

  private countsAs(room: Room, device: Device, key: string): void {
    const { member } = device;
    const name = countName(key);
    const others = [...room.members.values()].filter((d) => d !== device);
    const taken = new Set(others.flatMap((d) => d.member.counts?.number ?? []));
    // There are fewer places in a room than numbers.
    const number = member.counts?.name === name ? member.counts.number! : this.countNumbers.numberOf(name, taken)!;
    member.counts = { number, name };
    device.conn.send({ type: "count.offered", number, name, key });
    this.broadcastMembers(room);
    for (const phone of others) this.pairUp(room, phone, device);
  }

  private chooseWhoCounts(
    room: Room,
    device: Device,
    { name, yes }: Extract<ClientMessage, { type: "count.answer" }>,
  ): void {
    device.member.countedBy = { name, yes };
    this.broadcastMembers(room);
    for (const computer of room.members.values()) this.pairUp(room, device, computer);
  }

  /** The phone said yes to this computer, and both are at the same board. */
  private isCountedBy(phone: Device, computer: Device): boolean {
    const { countedBy, board, role } = phone.member;
    if (role !== "camera" || computer.member.role !== "scoreboard" || board !== computer.member.board) return false;
    if (phone.isGuest || computer.isGuest || !countedBy?.yes) return false;
    return countedBy.name === computer.member.counts?.name;
  }

  private pairUp(room: Room, phone: Device, computer: Device): void {
    const name = computer.member.counts?.name;
    if (name === undefined || this.isTestEvening(room) || !this.isCountedBy(phone, computer)) return;
    const key = newCountKey();
    phone.conn.send({ type: "count.pair", with: computer.member.clientId, name, key });
    computer.conn.send({ type: "count.pair", with: phone.member.clientId, name, key });
  }

  /** As passOn, and only between a phone and the computer that it said yes to. */
  private passToCount(room: Room, from: Member, { to, data }: Extract<ClientMessage, { type: "count.signal" }>): void {
    const [me, target] = [room.members.get(from.clientId)!, room.members.get(to)];
    if (!this.video || !target || this.isTestEvening(room)) return;
    const [phone, computer] = isFromPhone(data) ? [me, target] : [target, me];
    if (!this.isCountedBy(phone, computer)) return;
    if ((target.conn.waiting?.() ?? 0) > VIDEO_WAITING_BYTES) return;
    target.conn.send({ type: "count.signal", from: from.clientId, data });
  }

  /** What the screens of a home ask about its own last turn while the other home is up, for each board. */
  private asides(room: Room): Pick<Extract<ServerMessage, { type: "state" }>, "fourthDarts" | "dartsLeft"> | undefined {
    const boards = this.boardsOf(room);
    if (!room.game || !boards) return undefined;
    const { id, log } = room.game;
    const s = gameState(log);
    const all = boards.map(({ board }) => ({ board, cameras: this.partOf(room, board).cameras }));
    const fourthDarts = all.flatMap(({ cameras }) => {
      const fourth = cameras.fourthHere(s);
      return fourth ? [{ turn: fourth.turn, dart: asDart(fourth.dart) }] : [];
    });
    // Not while a dart there waits for its turn: that one has to stay.
    const mayLeave = (board: number) => !room.held.some((c) => c.board === board && c.type === "throw");
    const dartsLeft = all
      .filter(({ board, cameras }) => mayLeave(board) && cameras.seesDartsLeft(s, id, this.now()))
      .map(({ board }) => board);
    if (fourthDarts.length + dartsLeft.length === 0) return undefined;
    return { ...(fourthDarts.length > 0 && { fourthDarts }), ...(dartsLeft.length > 0 && { dartsLeft }) };
  }

  /** Not on a test evening: people score then. In a match between two homes `asides` says it for each. */
  private fourthDart(room: Room): number | undefined {
    if (!room.game || this.isTestEvening(room) || this.boardsOf(room)) return undefined;
    return this.camerasUp(room).fourthDart(gameState(room.game.log));
  }

  /** What a camera asks about: the visit as it is now, or null when it began to ask before that. */
  private question(room: Room, msg: Extract<ClientMessage, { type: "camera.status" }>): Question | null | undefined {
    if (msg.asksDartsOut !== true) return undefined;
    if (!room.game || (msg.seq !== undefined && msg.seq < room.visitSince)) return null;
    return this.visitNow(room.game);
  }

  private visitNow({ id, log }: { id: string; log: GameLog }): Question {
    const { turnIndex: turn, log: now } = gameState(log);
    return { game: id, turn, darts: dartsIn(now.turns[turn]!) };
  }

  private dartsOut(room: Room): number | undefined {
    // The darts in the score of the computer's turn aren't in the board.
    if (!room.game || this.isTestEvening(room) || this.computerIsUp(room)) return undefined;
    return this.camerasUp(room).dartsOut(gameState(room.game.log), room.game.id, this.now());
  }

  /**
   * What the screens show beside the game, when that changed without the game. A report can be of a fourth dart, or settle
   * which three landed; a camera can begin or stop to ask whether the darts are out, or be gone.
   */
  private tellAsides(room: Room): void {
    const [fourth, out, waits] = [this.fourthDart(room), this.dartsOut(room), this.waitsForDarts(room)];
    const held = JSON.stringify(this.heldNow(room));
    const besides = JSON.stringify(this.asides(room));
    const isSame = fourth === room.toldFourth && out === room.toldOut && waits === room.toldWaits;
    if (isSame && held === room.toldHeld && besides === room.toldBesides) return;
    room.toldFourth = fourth;
    room.toldOut = out;
    room.toldWaits = waits;
    room.toldHeld = held;
    room.toldBesides = besides;
    room.seq++;
    this.broadcast(room, this.stateMessage(room));
  }

  private stateMessage(room: Room, cause?: Caused): ServerMessage {
    const waitsForNext = room.fullTurn && !room.fullTurn.timer;
    const held = this.heldNow(room);
    const bull = this.bullNow(room);
    return {
      type: "state",
      seq: room.seq,
      game: room.game ? toSnapshot(room.game.id, room.game.log) : null,
      ...(bull && { bull }),
      // As in `bull`: it came in through the schema.
      ...(room.setup && { setup: room.setup.config as Bull["config"] }),
      ...(room.toldFourth !== undefined && { fourthDart: room.toldFourth }),
      ...(room.toldOut !== undefined && { dartsOut: room.toldOut }),
      ...(room.toldWaits !== undefined && { waitsForDarts: room.toldWaits }),
      ...(waitsForNext && { waitsForNext: gameState(room.game!.log).turnIndex }),
      ...(held && { held }),
      ...this.asides(room),
      ...(cause && { cause: { ...cause, command: asStored(cause.command) } }),
    };
  }

  private broadcastMembers(room: Room): void {
    const wasTest = room.toldTest;
    this.tellMembers(room);
    if (!wasTest || room.toldTest) return;
    // Nobody got a key during the test evening, and both can have said since then that they want it.
    const all = [...room.members.values()];
    for (const phone of all) for (const computer of all) this.pairUp(room, phone, computer);
  }

  private tellMembers(room: Room): void {
    room.toldTest = this.isTestEvening(room);
    room.toldVideos = new Map(room.videos);
    const boards = this.boardsOf(room);
    const asking = [...room.members.values()].flatMap(({ member, asks }) => {
      if (asks === undefined) return [];
      const from = this.whoAnswers(room, asks);
      return [{ id: member.clientId, asks: { board: asks, ...(from !== undefined && { from }) } }];
    });
    /** With the questions that this one can answer, and what is about itself. */
    const membersFor = (me: Device): Member[] =>
      this.membersOf(room, me.member.board, me.isGuest).map((m) => {
        const isMe = m.clientId === me.member.clientId;
        const q = asking.find((a) => a.id === m.clientId);
        const isForMe = q && (isMe || (canAnswer(me) && me.member.board === q.asks.from));
        return {
          ...{ ...m, ...(isForMe && { asks: q.asks }) },
          ...(isMe && me.denied && { denied: this.toldNo(me.denied) }),
          ...(isMe && me.isGuest && { guest: true as const }),
        };
      });
    const waiting = boards ? undefined : this.waitingFor(room);
    const known = boards && this.matches!.guest(room.code);
    const guest = known && { ...known, connected: [...room.members.values()].some((d) => d.isGuest) };
    const about = (me?: Device): ServerMessage => ({
      type: "members",
      members: me ? membersFor(me) : this.membersOf(room),
      ...(room.toldTest && { testEvening: true }),
      ...(boards && { boards }),
      ...(waiting && { waiting }),
      ...(me && guest && canAnswer(me) && { guest }),
    });
    if (!boards) return this.broadcast(room, about());
    for (const device of room.members.values()) {
      const message = about(device);
      // Even without news in it, the moment would tell that something changed in the other home. That time goes by is none.
      const told = JSON.stringify(message, (key, value: unknown) => (key === "wait" ? undefined : value));
      if (told === device.toldMembers) continue;
      device.toldMembers = told;
      device.conn.send(message);
    }
  }

  private toldNo({ by, times, until, out }: Denied): NonNullable<Member["denied"]> {
    return { by, times, wait: Math.max(0, until - this.now()), ...(out && { out }) };
  }

  private broadcast(room: Room, message: ServerMessage): void {
    for (const { conn, member } of room.members.values()) {
      if (message.type !== "state" || !message.cause) conn.send(message);
      else {
        const { command, noDart } = message.cause;
        const by = this.asSeenFrom(room, member.board, message.cause.by);
        // That place is on the board of who is up. A camera at the other one can see a real dart there.
        const isTheirs = noDart !== undefined && this.isElsewhere(room, member.board);
        const cause = { command, by, ...(noDart && !isTheirs && { noDart }) };
        conn.send(by === message.cause.by && !isTheirs ? message : { ...message, cause });
      }
    }
  }
}

/** Whether a person at this device can say who belongs at its board. A camera phone looks at the board. */
const canAnswer = (d: Device): d is Device & { member: { board: number } } =>
  d.member.board !== undefined && d.member.role !== "camera" && !d.isGuest;

/** Its key doesn't work any more. Gone at once, as when it loses its connection. It can come in again without a board. */
const goAway = (device: Device) => {
  device.leave();
  device.conn.close(CLOSE.later, "taken out");
};

/** Whether this device can show the game of the room. Only a page of Knurl itself has to: see HelloSchema. */
const canShow = (
  room: Room,
  { moves, games }: { moves?: boolean | undefined; games?: readonly string[] | undefined },
) => !room.game || !moves || (games ?? FIRST_GAMES).includes(gameName(room.game.log.config));

/** Nobody has said or decided anything about this round yet. */
const isThrowing = (log: BullLog) => log.starts === undefined && !log.asks;

/** Whether more than one person throws at this board. Otherwise there is no doubt who threw a dart. */
const hasPeople = ({ config }: GameLog, board: number | undefined) =>
  config.players.filter((_, player) => throwsAt(config, player, board)).length > 1;

/** Commands a phone can queue while offline: they carry an op, and may carry the position they expect. */
function isQueueable(c: GameCommand): c is Extract<GameCommand, { type: "throw" | "visit" | "takeout" }> {
  return c.type === "throw" || c.type === "visit" || c.type === "takeout";
}

type Report = Extract<GameCommand, { type: "throw" | "takeout" }>;

/** Whether somebody still means a dart that is in the score: another one can have taken its place since. */
function isStillThere(
  { id, log }: { id: string; log: GameLog },
  { turn, was }: Extract<GameCommand, { type: "correct" | "remove" }>,
): boolean {
  if (!was) return true;
  const now = gameState(log).log.turns[turn];
  return was.game === id && Array.isArray(now) && was.darts.every((segment, i) => now[i]?.segment === segment);
}

const changeDart = (log: GameLog, cmd: Extract<GameCommand, { type: "correct" | "remove" }>) =>
  cmd.type === "remove" ? removeDart(log, cmd.turn, cmd.index) : correctDart(log, cmd.turn, cmd.index, cmd.dart);

/** How many darts that were thrown after it this correction takes away. */
const takenBy = (
  { id, log }: { id: string; log: GameLog },
  cmd: Extract<GameCommand, { type: "correct" | "remove" }>,
) => dartsLostBy(fromSnapshot(toSnapshot(id, log)), cmd.turn, cmd.index, cmd.type === "remove" ? null : cmd.dart).darts;

/**
 * Whether somebody threw or ended a turn after what the sender of an undo had seen. Not when the game went back: that can be
 * his own undo, just before this one. The computer's darts don't matter either, because an undo goes back past them.
 */
function wentOn(
  { id, log }: { id: string; log: GameLog },
  seen: NonNullable<Extract<GameCommand, { type: "undo" }>["seen"]>,
): boolean {
  if (seen.game !== id) return true;
  const { turnIndex, turns, log: now } = gameState(log);
  const darts = dartsIn(now.turns[turnIndex]!);
  if (turnIndex < seen.turn || (turnIndex === seen.turn && darts <= seen.darts)) return false;
  const isOnlyComputers = turnIndex === seen.turn || (turnIndex === seen.turn + 1 && darts === 0);
  return !(isOnlyComputers && isComputer(log.config, turns[seen.turn]!.player));
}

/** A dart that was taken out, in words that every page knows (see CauseSchema): the game itself says what is left. */
function asKnown({ turn, index }: Extract<GameCommand, { type: "remove" }>, current: number): Cause {
  if (turn === current) return { type: "undo" };
  return { type: "correct", turn, index, dart: { segment: "MISS" }, source: "manual" };
}

/** What a detector saw, as opposed to a dart tapped on the camera's screen. */
function isReport(c: GameCommand): c is Report {
  return c.type === "takeout" || (c.type === "throw" && c.source !== "manual");
}

/** On a test evening only a tap counts. */
const isTap = (c: Report) => c.source === "manual";
const savesPictures = (room: Room) => [...room.members.values()].some((m) => m.member.camera?.pictures);

const asDart = ({ segment, x, y, confidence }: Dart & { confidence?: number }) => ({
  segment,
  ...(x !== undefined && y !== undefined && { x, y }),
  ...(confidence !== undefined && { confidence }),
});

/**
 * Applies what the cameras made of a visit; darts after a bust or a win are left out. Not a change that would take away
 * a dart of a person that way: then the first report stays, and people can correct it themselves.
 */
function applyChanges(
  log: GameLog,
  turn: number,
  changes: readonly Change[],
  isByPerson: (index: number) => boolean,
): { log: GameLog; applied: Change[] } {
  const applied: Change[] = [];
  const count = () => dartsIn(log.turns[turn]!);
  for (const c of changes) {
    if (c.type === "replace") {
      const next = correctDart(log, turn, c.index, asDart(c.dart));
      const left = dartsIn(next.turns[turn]!);
      if (Array.from({ length: count() - left }, (_, i) => left + i).some(isByPerson)) continue;
      log = next;
    } else if (!gameState(log).turnClosed && !gameState(log).finished) log = throwDart(log, asDart(c.dart));
    applied.push(c);
  }
  return { log, applied };
}

/**
 * A command as the room sees it. Board positions to 0.1 mm, as the log stores them, so the echo matches the
 * dart in the state. Not a camera's `view`: whoever knows its id can speak for that camera. Nor what somebody saw before
 * a correction or an undo.
 */
function asStored(c: Cause): Cause {
  if ("view" in c) {
    const { view: _, ...rest } = c;
    return asStored(rest);
  }
  if ("was" in c) {
    const { was: _, ...rest } = c;
    return asStored(rest);
  }
  if ("seen" in c) {
    const { seen: _, ...rest } = c;
    return rest;
  }
  if ("follows" in c) {
    const { follows: _, ...rest } = c;
    return rest;
  }
  if ("takes" in c) {
    const { takes: _, ...rest } = c;
    return asStored(rest);
  }
  if ((c.type === "throw" || c.type === "correct") && c.dart.x !== undefined && c.dart.y !== undefined) {
    return { ...c, dart: { ...c.dart, x: roundPosition(c.dart.x), y: roundPosition(c.dart.y) } };
  }
  return c;
}
