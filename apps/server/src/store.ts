import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { GameConfig, GameLog, Turn } from "@knurl/rules";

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

/** Player names are matched case-insensitively, including non-ASCII letters. */
export const nameKey = (name: string) => name.trim().toLocaleLowerCase("en");

const MIGRATIONS: ((db: DatabaseSync) => void)[] = [
  (db) =>
    db.exec(`CREATE TABLE rooms (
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
     CREATE INDEX game_players_name ON game_players(name);`),
  // The room remembers its current game, so a dismissed game stays dismissed after a reload,
  // and player names get a Unicode-aware lookup key.
  (db) => {
    db.exec(`ALTER TABLE rooms ADD COLUMN current_game TEXT REFERENCES games(id);
      ALTER TABLE game_players ADD COLUMN name_key TEXT NOT NULL DEFAULT '';
      UPDATE rooms SET current_game = (
        SELECT id FROM games WHERE games.room = rooms.code AND status != 'abandoned'
        ORDER BY created_at DESC, rowid DESC LIMIT 1);`);
    const rows = db.prepare("SELECT game_id, seat, name FROM game_players").all() as {
      game_id: string;
      seat: number;
      name: string;
    }[];
    const set = db.prepare("UPDATE game_players SET name_key = ? WHERE game_id = ? AND seat = ?");
    for (const r of rows) set.run(nameKey(r.name), r.game_id, r.seat);
    db.exec("CREATE INDEX game_players_key ON game_players(name_key, game_id)");
  },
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
      this.transaction(() => {
        MIGRATIONS[v]!(this.db);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
      });
    }
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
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

  /** Makes a new game the room's current one; the previous game, if given, is marked abandoned. */
  startGame(room: string, id: string, log: GameLog, abandon: string | null): void {
    const t = this.now();
    this.transaction(() => {
      if (abandon)
        this.db.prepare("UPDATE games SET status = 'abandoned', updated_at = ? WHERE id = ?").run(t, abandon);
      this.db
        .prepare(
          "INSERT INTO games (id, room, kind, config, turns, status, winner, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', NULL, ?, ?)",
        )
        .run(id, room, log.config.kind, JSON.stringify(log.config), JSON.stringify(log.turns), t, t);
      const seat = this.db.prepare("INSERT INTO game_players (game_id, seat, name, name_key) VALUES (?, ?, ?, ?)");
      log.config.players.forEach((name, i) => seat.run(id, i, name, nameKey(name)));
      this.db.prepare("UPDATE rooms SET current_game = ?, last_used_at = ? WHERE code = ?").run(id, t, room);
    });
  }

  /** Leaves the room without a current game; an unfinished game is marked abandoned. */
  dismissGame(room: string, id: string, abandon: boolean): void {
    const t = this.now();
    this.transaction(() => {
      if (abandon) this.db.prepare("UPDATE games SET status = 'abandoned', updated_at = ? WHERE id = ?").run(t, id);
      this.db.prepare("UPDATE rooms SET current_game = NULL, last_used_at = ? WHERE code = ?").run(t, room);
    });
  }

  updateGame(id: string, turns: Turn[], status: GameStatus, winner: number | null): void {
    this.db
      .prepare("UPDATE games SET turns = ?, status = ?, winner = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(turns), status, winner, this.now(), id);
  }

  /**
   * The same, but only if the game in the database is still active and `from` is its last turn list. While an update is
   * going on, the old server and the new one can both have it in memory. False when it wasn't saved.
   */
  updateGameFrom(from: Turn[], id: string, turns: Turn[], status: GameStatus, winner: number | null): boolean {
    const r = this.db
      .prepare(
        "UPDATE games SET turns = ?, status = ?, winner = ?, updated_at = ? WHERE id = ? AND status = 'active' AND turns = ?",
      )
      .run(JSON.stringify(turns), status, winner, this.now(), id, JSON.stringify(from));
    return r.changes === 1;
  }

  getGame(id: string): GameRecord | undefined {
    const row = this.db.prepare("SELECT * FROM games WHERE id = ?").get(id) as GameRow | undefined;
    return row && toRecord(row);
  }

  /** The game the room shows, if any. */
  currentGame(room: string): GameRecord | undefined {
    const row = this.db
      .prepare("SELECT g.* FROM rooms r JOIN games g ON g.id = r.current_game WHERE r.code = ?")
      .get(room) as GameRow | undefined;
    return row && toRecord(row);
  }

  roomGames(room: string, limit = 50): GameRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM games WHERE room = ? ORDER BY created_at DESC, rowid DESC LIMIT ?")
      .all(room, limit) as unknown as GameRow[];
    return rows.map(toRecord);
  }

  /** The newest `limit` games in a room that a player (by name, case-insensitive) took part in. */
  playerGames(room: string, name: string, limit = 200): GameRecord[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT g.* FROM games g JOIN game_players p ON p.game_id = g.id
         WHERE g.room = ? AND p.name_key = ? ORDER BY g.created_at DESC, g.rowid DESC LIMIT ?`,
      )
      .all(room, nameKey(name), limit) as unknown as GameRow[];
    return rows.map(toRecord);
  }

  /** Deletes rooms (and their games) unused since `before`, except the codes in `keep`. Returns how many. */
  deleteIdleRooms(before: number, keep: ReadonlySet<string>): number {
    const codes = (this.db.prepare("SELECT code FROM rooms WHERE last_used_at < ?").all(before) as { code: string }[])
      .map((r) => r.code)
      .filter((c) => !keep.has(c));
    this.transaction(() => {
      for (const code of codes) {
        this.db.prepare("UPDATE rooms SET current_game = NULL WHERE code = ?").run(code);
        this.db.prepare("DELETE FROM game_players WHERE game_id IN (SELECT id FROM games WHERE room = ?)").run(code);
        this.db.prepare("DELETE FROM games WHERE room = ?").run(code);
        this.db.prepare("DELETE FROM rooms WHERE code = ?").run(code);
      }
    });
    return codes.length;
  }
}

function toRecord(row: GameRow): GameRecord {
  return {
    id: row.id,
    room: row.room,
    log: { config: JSON.parse(row.config) as GameConfig, turns: JSON.parse(row.turns) as Turn[] },
    status: row.status,
    winner: row.winner,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
