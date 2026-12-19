import { randomBytes } from "node:crypto";
import {
  ROLE_COMMANDS,
  parseClientMessage,
  toSnapshot,
  type ErrorCode,
  type GameCommand,
  type Member,
  type ServerMessage,
} from "@knurl/protocol";
import {
  GameError,
  correctDart,
  gameState,
  newGame,
  takeout,
  throwDart,
  undo,
  type Dart,
  type GameLog,
} from "@knurl/rules";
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
}

export const MAX_MEMBERS_PER_ROOM = 16;

class NoGameError extends Error {
  readonly code = "no-game";
}

/** WebSocket close codes the hub uses. */
export const CLOSE = { noRoom: 4404, roomFull: 4429, helloTimeout: 4400 } as const;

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

  constructor(
    private readonly store: Store,
    private readonly ids: { client(): string; game(): string } = {
      client: () => randomId("c"),
      game: () => randomId("g"),
    },
  ) {}

  /** Creates a room with a fresh code. */
  createRoom(): string {
    for (;;) {
      const code = randomRoomCode();
      if (this.store.createRoom(code)) return code;
    }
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
    const error = (code: ErrorCode, message: string, id?: string) =>
      conn.send({ type: "error", code, message, ...(id !== undefined && { id }) });

    return {
      get joined() {
        return joined !== null;
      },
      message: (raw) => {
        const parsed = parseClientMessage(raw);
        if (!parsed.ok) return error("bad-message", parsed.error, parsed.id);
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
            return conn.close(CLOSE.roomFull, "room full");
          }
          const member: Member = { clientId: this.ids.client(), role: msg.role, ...(msg.name && { name: msg.name }) };
          room.members.set(member.clientId, { conn, member });
          joined = { room, member };
          this.store.touchRoom(room.code);
          conn.send({ type: "welcome", protocol: 0, room: room.code, clientId: member.clientId, role: member.role });
          this.broadcastMembers(room);
          conn.send(this.stateMessage(room));
          return;
        }
        if (!joined) return error("not-joined", "Send hello first", msg.id);
        const { room, member } = joined;
        if (!ROLE_COMMANDS[member.role].includes(msg.type)) {
          return error("forbidden", `A ${member.role} cannot send ${msg.type}`, msg.id);
        }
        try {
          this.apply(room, msg);
        } catch (e) {
          if (e instanceof GameError || e instanceof NoGameError) return error(e.code, e.message, msg.id);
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

  private room(code: string): Room {
    let room = this.rooms.get(code);
    if (!room) {
      const g = this.store.currentGame(code);
      room = { code, members: new Map(), game: g ? { id: g.id, log: g.log } : null, seq: 0 };
      this.rooms.set(code, room);
    }
    return room;
  }

  private apply(room: Room, cmd: GameCommand): void {
    if (cmd.type === "game.start") {
      const log = newGame(cmd.config);
      if (room.game && !gameState(room.game.log).finished) {
        this.store.updateGame(room.game.id, room.game.log.turns, "abandoned", null);
      }
      const id = this.ids.game();
      this.store.createGame(id, room.code, log);
      room.game = { id, log };
      return;
    }
    const game = room.game;
    if (!game) throw new NoGameError("No game in progress; start one first");
    if (cmd.type === "game.abandon") {
      if (!gameState(game.log).finished) this.store.updateGame(game.id, game.log.turns, "abandoned", null);
      room.game = null;
      return;
    }
    const dart = (d: { segment: Dart["segment"]; x?: number | undefined; y?: number | undefined }): Dart =>
      d.x !== undefined && d.y !== undefined ? { segment: d.segment, x: d.x, y: d.y } : { segment: d.segment };
    switch (cmd.type) {
      case "throw":
        game.log = throwDart(game.log, dart(cmd.dart));
        break;
      case "takeout":
        game.log = takeout(game.log);
        break;
      case "correct":
        game.log = correctDart(game.log, cmd.turn, cmd.index, dart(cmd.dart));
        break;
      case "undo":
        game.log = undo(game.log);
        break;
    }
    const s = gameState(game.log);
    this.store.updateGame(game.id, game.log.turns, s.finished ? "finished" : "active", s.winner);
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
