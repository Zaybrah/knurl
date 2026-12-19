import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Dart, GameConfig, GameLog } from "@knurl/rules";

export type GameStatus = "active" | "finished" | "abandoned";

export interface GameRecord {
  id: string;
  room: string;
  log: GameLog;
  status: GameStatus;
  winner: number | null;
  createdAt: number;
  updatedAt: number;
}

interface GameRow {
  id: string;
  room: string;
  config: string;
  turns: string;
  status: GameStatus;
  winner: number | null;
  created_at: number;
  updated_at: number;
}

const MIGRATIONS = [
  `CREATE TABLE rooms (
     code TEXT PRIMARY KEY,
     created_at INTEGER NOT NULL,
     last_used_at INTEGER NOT NULL
   );
   CREATE TABLE games (
     id TEXT PRIMARY KEY,
     room TEXT NOT NULL REFERENCES rooms(code),
     kind TEXT NOT NULL,
     config TEXT NOT NULL,
     turns TEXT NOT NULL,
     status TEXT NOT NULL,
     winner INTEGER,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE INDEX games_room ON games(room, created_at);
   CREATE TABLE game_players (
     game_id TEXT NOT NULL REFERENCES games(id),
     seat INTEGER NOT NULL,
     name TEXT NOT NULL COLLATE NOCASE,
     PRIMARY KEY (game_id, seat)
   );
   CREATE INDEX game_players_name ON game_players(name);`,
];

/** All persistence. Synchronous, so commands in a room are applied and saved one at a time. */
export class Store {
  private readonly db: DatabaseSync;

  constructor(
    path: string,
    private readonly now: () => number = Date.now,
  ) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  private migrate(): void {
    const { user_version } = this.db.prepare("PRAGMA user_version").get() as { user_version: number };
    for (let v = user_version; v < MIGRATIONS.length; v++) {
      this.db.exec("BEGIN");
      try {
        this.db.exec(MIGRATIONS[v]!);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
        this.db.exec("COMMIT");
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw e;
      }
    }
  }

  ping(): boolean {
    return (this.db.prepare("SELECT 1 AS ok").get() as { ok: number }).ok === 1;
  }

  close(): void {
    this.db.close();
  }

  /** Returns false if the code is taken. */
  createRoom(code: string): boolean {
    const t = this.now();
    const r = this.db
      .prepare("INSERT OR IGNORE INTO rooms (code, created_at, last_used_at) VALUES (?, ?, ?)")
      .run(code, t, t);
    return r.changes === 1;
  }

  roomExists(code: string): boolean {
    return this.db.prepare("SELECT 1 FROM rooms WHERE code = ?").get(code) !== undefined;
  }

  touchRoom(code: string): void {
    this.db.prepare("UPDATE rooms SET last_used_at = ? WHERE code = ?").run(this.now(), code);
  }

  createGame(id: string, room: string, log: GameLog): void {
    const t = this.now();
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          "INSERT INTO games (id, room, kind, config, turns, status, winner, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', NULL, ?, ?)",
        )
        .run(id, room, log.config.kind, JSON.stringify(log.config), JSON.stringify(log.turns), t, t);
      const seat = this.db.prepare("INSERT INTO game_players (game_id, seat, name) VALUES (?, ?, ?)");
      log.config.players.forEach((name, i) => seat.run(id, i, name));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  updateGame(id: string, turns: Dart[][], status: GameStatus, winner: number | null): void {
    this.db
      .prepare("UPDATE games SET turns = ?, status = ?, winner = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(turns), status, winner, this.now(), id);
  }

  getGame(id: string): GameRecord | undefined {
    const row = this.db.prepare("SELECT * FROM games WHERE id = ?").get(id) as GameRow | undefined;
    return row && toRecord(row);
  }

  /** The room's most recent game that was not abandoned, to show after a restart. */
  currentGame(room: string): GameRecord | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM games WHERE room = ? AND status != 'abandoned' ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(room) as GameRow | undefined;
    return row && toRecord(row);
  }

  roomGames(room: string, limit = 50): GameRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM games WHERE room = ? ORDER BY created_at DESC, rowid DESC LIMIT ?")
      .all(room, limit) as unknown as GameRow[];
    return rows.map(toRecord);
  }

  /** Games a player (by name, case-insensitive) took part in, newest first. */
  playerGames(name: string, limit = 500): GameRecord[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT g.* FROM games g JOIN game_players p ON p.game_id = g.id
         WHERE p.name = ? ORDER BY g.created_at DESC, g.rowid DESC LIMIT ?`,
      )
      .all(name, limit) as unknown as GameRow[];
    return rows.map(toRecord);
  }
}

function toRecord(row: GameRow): GameRecord {
  return {
    id: row.id,
    room: row.room,
    log: { config: JSON.parse(row.config) as GameConfig, turns: JSON.parse(row.turns) as Dart[][] },
    status: row.status,
    winner: row.winner,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
