import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { GAME_NAMES, gameName, type BullLog, type GameConfig, type GameLog, type Turn } from "@knurl/rules";
import { Matches } from "./matches";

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

/**
 * The games of a room, with those of its matches with another home. Never the other way round: whoever is in the room of a
 * match sees only what was played there. Takes the code twice.
 */
const IN_ROOM = "(room = ? OR room IN (SELECT room FROM matches WHERE home = ?))";

/**
 * A newer version can have saved other games, when this one runs again on its database. People don't see those here, and
 * they stay as they are for when that version is back.
 */
const IS_KNOWN = `kind IN (${GAME_NAMES.map((name) => `'${name}'`).join(", ")})`;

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
  // Matches between two homes, each in a room of its own. Only new tables, and with ON DELETE CASCADE: a version from before
  // this deletes rooms without knowing them, during an update or after going back, and may not fail on that.
  // `seen_at`: when somebody of the other home was last there. `at_home`: the first home plays in its own room meanwhile.
  (db) =>
    db.exec(`CREATE TABLE matches (
       room TEXT PRIMARY KEY REFERENCES rooms(code) ON DELETE CASCADE,
       home TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
       name_1 TEXT NOT NULL,
       name_2 TEXT,
       link BLOB NOT NULL,
       created_at INTEGER NOT NULL,
       joined_at INTEGER,
       seen_at INTEGER NOT NULL,
       at_home INTEGER NOT NULL DEFAULT 0,
       closed_at INTEGER
     );
     CREATE INDEX matches_home ON matches(home);
     CREATE UNIQUE INDEX matches_open ON matches(home) WHERE closed_at IS NULL;
     CREATE TABLE match_keys (
       hash BLOB PRIMARY KEY,
       room TEXT NOT NULL REFERENCES matches(room) ON DELETE CASCADE,
       board INTEGER NOT NULL,
       created_at INTEGER NOT NULL
     );
     CREATE INDEX match_keys_room ON match_keys(room, board);`),
  // The key of the device that the first home let in at the board of the other one, until somebody there says that it is
  // theirs: `guest` is its id, and `guest_role` what kind of device it is. One in a match.
  (db) =>
    db.exec(`ALTER TABLE match_keys ADD COLUMN guest TEXT;
     ALTER TABLE match_keys ADD COLUMN guest_role TEXT;
     CREATE UNIQUE INDEX match_keys_guest ON match_keys(room) WHERE guest IS NOT NULL;`),
  // People throw for the bull before a game: see BullLog. A version from before this leaves the table alone, and with ON
  // DELETE CASCADE it can still delete rooms. `after_game`: the last game of the room then. With another one since, which such
  // a version can have started, this is over. `seen_at`: when somebody was last there.
  (db) =>
    db.exec(`CREATE TABLE bulls (
       room TEXT PRIMARY KEY REFERENCES rooms(code) ON DELETE CASCADE,
       id TEXT NOT NULL,
       log TEXT NOT NULL,
       after_game TEXT,
       seen_at INTEGER NOT NULL
     );`),
];

const LAST_GAME = "(SELECT id FROM games WHERE room = ? ORDER BY rowid DESC LIMIT 1)";

/** All persistence. Synchronous, so commands in a room are applied and saved one at a time. */
export class Store {
  private readonly db: DatabaseSync;
  readonly matches: Matches;

  constructor(
    path: string,
    private readonly now: () => number = Date.now,
  ) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.migrate();
    this.matches = new Matches(this.db, (work) => this.transaction(work), this.now);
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

  /**
   * The room of a match also keeps the first home's own room, where its games show. Here too, and not only in
   * deleteIdleRooms: a version from before matches deletes by this time alone.
   */
  touchRoom(code: string): void {
    this.db
      .prepare("UPDATE rooms SET last_used_at = ? WHERE code = ? OR code = (SELECT home FROM matches WHERE room = ?)")
      .run(this.now(), code, code);
  }

  /** Makes a new game the room's current one; the previous game, if given, is marked abandoned. */
  startGame(room: string, id: string, log: GameLog, abandon: string | null): void {
    this.transaction(() => {
      if (abandon) this.abandon(abandon);
      this.insertGame(room, id, log);
    });
  }

  private abandon(id: string): void {
    this.db.prepare("UPDATE games SET status = 'abandoned', updated_at = ? WHERE id = ?").run(this.now(), id);
  }

  /** In a transaction, before the room gets something else. Nobody saw that game, so nobody can say that it is over. */
  private abandonUnknown(room: string): void {
    this.db
      .prepare(
        `UPDATE games SET status = 'abandoned', updated_at = ?
         WHERE id = (SELECT current_game FROM rooms WHERE code = ?) AND status = 'active' AND NOT ${IS_KNOWN}`,
      )
      .run(this.now(), room);
  }

  /** In a transaction. */
  private insertGame(room: string, id: string, log: GameLog): void {
    this.abandonUnknown(room);
    const t = this.now();
    this.db
      .prepare(
        "INSERT INTO games (id, room, kind, config, turns, status, winner, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', NULL, ?, ?)",
      )
      .run(id, room, gameName(log.config), JSON.stringify(log.config), JSON.stringify(log.turns), t, t);
    const seat = this.db.prepare("INSERT INTO game_players (game_id, seat, name, name_key) VALUES (?, ?, ?, ?)");
    log.config.players.forEach((name, i) => seat.run(id, i, name, nameKey(name)));
    this.db.prepare("UPDATE rooms SET current_game = ?, last_used_at = ? WHERE code = ?").run(id, t, room);
  }

  /** People throw for the bull, so the room has no game until that is over. `abandon`: as in startGame. */
  startBull(room: string, id: string, log: BullLog, abandon: string | null): string {
    const text = JSON.stringify(log);
    this.transaction(() => {
      if (abandon) this.abandon(abandon);
      this.abandonUnknown(room);
      this.db.prepare("UPDATE rooms SET current_game = NULL, last_used_at = ? WHERE code = ?").run(this.now(), room);
      this.db
        .prepare(`INSERT OR REPLACE INTO bulls (room, id, log, after_game, seen_at) VALUES (?, ?, ?, ${LAST_GAME}, ?)`)
        .run(room, id, text, room, this.now());
    });
    return text;
  }

  /** `saved`: as it is in the database, to say later what a change is based on. */
  currentBull(room: string): { id: string; log: BullLog; saved: string; seenAt: number } | undefined {
    const row = this.db
      .prepare(`SELECT id, log, seen_at FROM bulls WHERE room = ? AND after_game IS ${LAST_GAME}`)
      .get(room, room) as { id: string; log: string; seen_at: number } | undefined;
    return row && { id: row.id, log: JSON.parse(row.log) as BullLog, saved: row.log, seenAt: row.seen_at };
  }

  /** The last one there leaves. */
  leaveBull(room: string): void {
    this.db.prepare("UPDATE bulls SET seen_at = ? WHERE room = ?").run(this.now(), room);
  }

  dropBull(room: string): void {
    this.db.prepare("DELETE FROM bulls WHERE room = ?").run(room);
  }

  /** What is saved now, or null when it was another one by then: two servers can have it in memory, as with a game. */
  updateBull(room: string, id: string, from: string, log: BullLog): string | null {
    const text = JSON.stringify(log);
    const r = this.db
      .prepare(
        `UPDATE bulls SET log = ?, seen_at = ? WHERE room = ? AND id = ? AND log = ? AND after_game IS ${LAST_GAME}`,
      )
      .run(text, this.now(), room, id, from, room);
    return r.changes === 1 ? text : null;
  }

  /** The game begins. False, and nothing changed, when it did so already, or when something else was decided since. */
  endBull(room: string, bull: string, from: string, id: string, log: GameLog): boolean {
    return this.transaction(() => {
      const r = this.db
        .prepare(`DELETE FROM bulls WHERE room = ? AND id = ? AND log = ? AND after_game IS ${LAST_GAME}`)
        .run(room, bull, from, room);
      if (r.changes === 0) return false;
      this.insertGame(room, id, log);
      return true;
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

  /**
   * `from`: the turns that this server knows. False, and nothing saved, when the game has other ones by now or the room has another game:
   * while an update is going on, the old server and the new one can both have it in memory.
   */
  updateGame(id: string, from: Turn[], turns: Turn[], status: GameStatus, winner: number | null): boolean {
    const r = this.db
      .prepare(
        `UPDATE games SET turns = ?, status = ?, winner = ?, updated_at = ?
         WHERE id = ? AND turns = ? AND EXISTS (SELECT 1 FROM rooms WHERE code = games.room AND current_game = games.id)`,
      )
      .run(JSON.stringify(turns), status, winner, this.now(), id, JSON.stringify(from));
    return r.changes === 1;
  }

  /** Also one that this version doesn't know: its turns are needed for what a phone saw of it. */
  getGame(id: string): GameRecord | undefined {
    const row = this.db.prepare("SELECT * FROM games WHERE id = ?").get(id) as GameRow | undefined;
    return row && toRecord(row);
  }

  /** The game the room shows, if any. */
  currentGame(room: string): GameRecord | undefined {
    const row = this.db
      .prepare(`SELECT g.* FROM rooms r JOIN games g ON g.id = r.current_game WHERE r.code = ? AND g.${IS_KNOWN}`)
      .get(room) as GameRow | undefined;
    return row && toRecord(row);
  }

  /** A game that shows in this room. */
  roomGame(room: string, id: string): GameRecord | undefined {
    const row = this.db
      .prepare(`SELECT * FROM games WHERE id = ? AND ${IN_ROOM} AND ${IS_KNOWN}`)
      .get(id, room, room) as GameRow | undefined;
    return row && toRecord(row);
  }

  roomGames(room: string, limit = 50): GameRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM games WHERE ${IN_ROOM} AND ${IS_KNOWN} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(room, room, limit) as unknown as GameRow[];
    return rows.map(toRecord);
  }

  /** The newest `limit` games in a room that a player (by name, case-insensitive) took part in. */
  playerGames(room: string, name: string, limit = 200): GameRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM games WHERE ${IN_ROOM} AND ${IS_KNOWN} AND EXISTS (SELECT 1 FROM game_players WHERE game_id = games.id AND name_key = ?)
         ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(room, room, nameKey(name), limit) as unknown as GameRow[];
    return rows.map(toRecord);
  }

  /**
   * Deletes rooms (and their games) unused since `before`, except the codes in `keep`. Returns how many. The rooms of
   * matches go together with the first home's own room, and only then. Until then one that nobody uses is only closed.
   */
  deleteIdleRooms(before: number, keep: ReadonlySet<string>): number {
    const idle = this.db.prepare("SELECT code FROM rooms WHERE last_used_at < ?").all(before) as { code: string }[];
    const codes = new Set(idle.map((r) => r.code).filter((c) => !keep.has(c)));
    const matches = this.db.prepare("SELECT room, home FROM matches").all() as { room: string; home: string }[];
    for (const { room, home } of matches) if (!codes.has(room)) codes.delete(home);
    for (const { room, home } of matches) if (!codes.has(home) && codes.delete(room)) this.matches.close(room);
    this.transaction(() => {
      for (const code of codes) {
        this.db.prepare("UPDATE rooms SET current_game = NULL WHERE code = ?").run(code);
        this.db.prepare("DELETE FROM game_players WHERE game_id IN (SELECT id FROM games WHERE room = ?)").run(code);
        this.db.prepare("DELETE FROM games WHERE room = ?").run(code);
        this.db.prepare("DELETE FROM rooms WHERE code = ?").run(code);
      }
    });
    return codes.size;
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
