import { randomBytes } from "node:crypto";
import {
  CLOSE_CODES,
  PROTOCOL_VERSION,
  ROLE_COMMANDS,
  isOtherProtocolHello,
  parseClientMessage,
  toSnapshot,
  type ErrorCode,
  type GameCommand,
  type Member,
  type ServerMessage,
} from "@knurl/protocol";
import { GameError, correctDart, gameState, newGame, takeout, throwDart, undo, type GameLog } from "@knurl/rules";
import type { Store } from "./store";

export interface Connection {
  send(message: ServerMessage): void;
  close(code: number, reason: string): void;
}

export interface Session {
  readonly joined: boolean;
  message(raw: string): void;
  close(): void;
}

interface Room {
  code: string;
  members: Map<string, { conn: Connection; member: Member }>;
  game: { id: string; log: GameLog } | null;
  seq: number;
  /** Room-wide budget for game commands, shared by all members. */
  tokens: number;
  refilledAt: number;
}

export interface HubOptions {
  /** A leg ends with an error once it has this many turns. */
  maxTurns?: number;
  /** A whole match ends with an error at this many turns; this bounds the cost of every command. */
  maxGameTurns?: number;
  /** Per-connection token bucket for incoming messages. */
  burst?: number;
  messagesPerSecond?: number;
  /** Room-wide budget for game commands, summed over all members. */
  roomBurst?: number;
  roomCommandsPerSecond?: number;
  now?: () => number;
  ids?: { client(): string; game(): string };
}

export const MAX_MEMBERS_PER_ROOM = 16;
export const MAX_TURNS_PER_LEG = 300;
export const ROOM_COMMANDS_PER_SECOND = 10;
// A long 4-player match of first to 5 needs about 1,300 turns. Together with the room budget this
// bounds the CPU one room can use: see the cost test in hub.test.ts.
export const MAX_TURNS_PER_GAME = 1500;

class HubError extends Error {
  constructor(
    readonly code: Extract<ErrorCode, "no-game" | "game-too-long">,
    message: string,
  ) {
    super(message);
  }
}

/** WebSocket close codes the hub uses. */
export const CLOSE = CLOSE_CODES;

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
  private readonly maxTurns: number;
  private readonly maxGameTurns: number;
  private readonly burst: number;
  private readonly perSecond: number;
  private readonly roomBurst: number;
  private readonly roomPerSecond: number;
  private readonly now: () => number;
  private readonly ids: { client(): string; game(): string };

  constructor(
    private readonly store: Store,
    options: HubOptions = {},
  ) {
    this.maxTurns = options.maxTurns ?? MAX_TURNS_PER_LEG;
    this.maxGameTurns = options.maxGameTurns ?? MAX_TURNS_PER_GAME;
    this.burst = options.burst ?? 30;
    this.perSecond = options.messagesPerSecond ?? 10;
    this.roomBurst = options.roomBurst ?? 30;
    this.roomPerSecond = options.roomCommandsPerSecond ?? ROOM_COMMANDS_PER_SECOND;
    this.now = options.now ?? Date.now;
    this.ids = options.ids ?? { client: () => randomId("c"), game: () => randomId("g") };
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
    if (room) return { members: [...room.members.values()].map((m) => m.member), game: room.game };
    const g = this.store.currentGame(code);
    return { members: [], game: g ? { id: g.id, log: g.log } : null };
  }

  open(conn: Connection): Session {
    let joined: { room: Room; member: Member } | null = null;
    let tokens = this.burst;
    let refilledAt = this.now();
    let warnedAt = -Infinity;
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

    return {
      get joined() {
        return joined !== null;
      },
      message: (raw) => {
        if (!allow()) return;
        const parsed = parseClientMessage(raw);
        if (!parsed.ok) {
          // A page loaded before an update speaks the old protocol: tell it to reload instead of failing quietly.
          if (!joined && isOtherProtocolHello(raw)) {
            error("bad-message", "Knurl was updated. Reload this page.", parsed.id);
            return conn.close(CLOSE.outdated, "protocol changed");
          }
          return error("bad-message", parsed.error, parsed.id);
        }
        const msg = parsed.value;
        if (msg.type === "hello") {
          if (joined) return error("bad-message", "Already joined", msg.id);
          if (!this.store.roomExists(msg.room)) {
            error("no-room", `Room ${msg.room} does not exist`, msg.id);
            return conn.close(CLOSE.noRoom, "no such room");
          }
          const room = this.room(msg.room);
          if (room.members.size >= MAX_MEMBERS_PER_ROOM) {
            error("forbidden", "This room is full", msg.id);
            if (room.members.size === 0) this.rooms.delete(room.code);
            return conn.close(CLOSE.roomFull, "room full");
          }
          const member: Member = { clientId: this.ids.client(), role: msg.role, ...(msg.name && { name: msg.name }) };
          room.members.set(member.clientId, { conn, member });
          joined = { room, member };
          this.store.touchRoom(room.code);
          conn.send({
            type: "welcome",
            protocol: PROTOCOL_VERSION,
            room: room.code,
            clientId: member.clientId,
            role: member.role,
          });
          this.broadcastMembers(room);
          conn.send(this.stateMessage(room));
          return;
        }
        if (!joined) return error("not-joined", "Send hello first", msg.id);
        const { room, member } = joined;
        if (!ROLE_COMMANDS[member.role].includes(msg.type)) {
          return error("forbidden", `A ${member.role} cannot send ${msg.type}`, msg.id);
        }
        if (!this.roomAllows(room)) return error("rate-limited", "This room is busy; slow down", msg.id);
        try {
          this.apply(room, msg);
        } catch (e) {
          if (e instanceof GameError || e instanceof HubError) return error(e.code, e.message, msg.id);
          throw e;
        }
        room.seq++;
        this.broadcast(room, this.stateMessage(room, { command: msg, by: member }));
      },
      close: () => {
        if (!joined) return;
        const { room, member } = joined;
        joined = null;
        room.members.delete(member.clientId);
        if (room.members.size === 0) this.rooms.delete(room.code);
        else this.broadcastMembers(room);
      },
    };
  }

  /** Every member's commands draw on one budget per room, so a full room cannot flood the server. */
  private roomAllows(room: Room): boolean {
    const t = this.now();
    room.tokens = Math.min(this.roomBurst, room.tokens + ((t - room.refilledAt) / 1000) * this.roomPerSecond);
    room.refilledAt = t;
    if (room.tokens < 1) return false;
    room.tokens -= 1;
    return true;
  }

  private room(code: string): Room {
    let room = this.rooms.get(code);
    if (!room) {
      const g = this.store.currentGame(code);
      // Seeded from the clock so seq keeps increasing when a room is reloaded from the database.
      room = {
        code,
        members: new Map(),
        game: g ? { id: g.id, log: g.log } : null,
        seq: this.now(),
        tokens: this.roomBurst,
        refilledAt: this.now(),
      };
      this.rooms.set(code, room);
    }
    return room;
  }

  /** Validates and saves a command, and only then changes the room, so memory never runs ahead of the database. */
  private apply(room: Room, cmd: GameCommand): void {
    if (cmd.type === "game.start") {
      const log = newGame(cmd.config);
      const abandon = room.game && !gameState(room.game.log).finished ? room.game.id : null;
      const id = this.ids.game();
      this.store.startGame(room.code, id, log, abandon);
      room.game = { id, log };
      return;
    }
    const game = room.game;
    if (!game) throw new HubError("no-game", "No game in progress; start one first");
    if (cmd.type === "game.abandon") {
      this.store.dismissGame(room.code, game.id, !gameState(game.log).finished);
      room.game = null;
      return;
    }
    let log: GameLog;
    switch (cmd.type) {
      case "throw":
        log = throwDart(game.log, cmd.dart);
        break;
      case "takeout":
        if (game.log.turns.length >= this.maxGameTurns) {
          throw new HubError("game-too-long", `A game can have at most ${this.maxGameTurns} turns`);
        }
        {
          const s = gameState(game.log);
          // A takeout after a won leg starts the next leg, which gets its own allowance.
          const legTurns = s.turns.filter((t) => t.leg === s.leg).length;
          if (s.legWinner === null && legTurns >= this.maxTurns) {
            throw new HubError("game-too-long", `A leg can have at most ${this.maxTurns} turns`);
          }
        }
        log = takeout(game.log);
        break;
      case "correct":
        log = correctDart(game.log, cmd.turn, cmd.index, cmd.dart);
        break;
      case "undo":
        log = undo(game.log);
        break;
    }
    const s = gameState(log);
    this.store.updateGame(game.id, log.turns, s.finished ? "finished" : "active", s.winner);
    game.log = log;
  }

  private stateMessage(room: Room, cause?: { command: GameCommand; by: Member }): ServerMessage {
    return {
      type: "state",
      seq: room.seq,
      game: room.game ? toSnapshot(room.game.id, room.game.log) : null,
      ...(cause && { cause }),
    };
  }

  private broadcastMembers(room: Room): void {
    this.broadcast(room, { type: "members", members: [...room.members.values()].map((m) => m.member) });
  }

  private broadcast(room: Room, message: ServerMessage): void {
    for (const { conn } of room.members.values()) conn.send(message);
  }
}
