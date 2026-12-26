import type { TrainingPicture } from "@knurl/protocol/training";
import type { Turn } from "@knurl/rules";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { readFile, rename, rm, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { StoredEvening, StoredPicture } from "./export";

const HOUR = 3_600_000;
/** Without a picture for this long, the next one starts another evening. */
export const EVENING_GAP_MS = 6 * HOUR;
/** How long the server remembers which room and games an evening's pictures are from. */
export const LINKED_MS = 48 * HOUR;
/**
 * A picture says how old it is, and the way to the server takes time on top of that. So one that seems to be made this
 * soon after an evening was deleted can be from before it. Deleting wins.
 */
const DELETE_MARGIN_MS = 10_000;
/** A phone can come back after a long time, with a clock that is wrong. */
const PRINTS_KEPT_MS = 365 * 24 * HOUR;
/** Without a picture for this long, a test evening ends once no game is going on. */
const TEST_ENDS_MS = 2 * HOUR;
/** What a file takes on the disk, more or less: whole blocks. */
const BLOCK = 4096;
/** The rest of the server needs room too. */
const MIN_FREE_BYTES = 5e9;
const MIN_FREE_PART = 0.1;

const MIGRATIONS = [
  `CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE phones (id INTEGER PRIMARY KEY AUTOINCREMENT, key_hash TEXT UNIQUE, added_at INTEGER NOT NULL);
  CREATE TABLE evenings (id TEXT PRIMARY KEY, room TEXT, test_only INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX evenings_room ON evenings(room);
  CREATE TABLE evening_games (
    evening TEXT NOT NULL REFERENCES evenings(id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    game TEXT,
    PRIMARY KEY (evening, number)
  );
  CREATE TABLE pictures (
    id TEXT PRIMARY KEY,
    evening TEXT NOT NULL REFERENCES evenings(id) ON DELETE CASCADE,
    phone INTEGER NOT NULL REFERENCES phones(id),
    game INTEGER NOT NULL,
    turn INTEGER NOT NULL,
    dart INTEGER,
    why TEXT NOT NULL,
    taken_at INTEGER NOT NULL,
    size INTEGER NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    seen TEXT NOT NULL
  );
  CREATE INDEX pictures_evening ON pictures(evening, taken_at);
  CREATE INDEX pictures_phone ON pictures(phone);`,
  // The score beside the pictures. `camera`: the darts before a person first changed them. `complete`: every change was
  // written down when it was made; otherwise the pictures can be from before one that nobody knows of.
  `CREATE TABLE visits (
    evening TEXT NOT NULL REFERENCES evenings(id) ON DELETE CASCADE,
    game INTEGER NOT NULL,
    turn INTEGER NOT NULL,
    darts TEXT NOT NULL,
    camera TEXT,
    complete INTEGER NOT NULL,
    PRIMARY KEY (evening, game, turn)
  );
  CREATE INDEX evening_games_game ON evening_games(game);
  -- Goes up with each new picture and each change of the score; and what it was at the last whole download.
  ALTER TABLE evenings ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE evenings ADD COLUMN downloaded INTEGER NOT NULL DEFAULT -1;`,
  // What was deleted, so that a phone can't bring it back by sending it later or again.
  // - `print`: of the file itself. It says nothing about what is on it.
  // - `deletes`: a phone's number, a new one after each delete of all its pictures. So it needs no clock.
  // - deleted_evenings: when an evening was, for pictures of it that hadn't been sent yet.
  `ALTER TABLE pictures ADD COLUMN print TEXT;
  CREATE INDEX pictures_print ON pictures(print);
  CREATE TABLE deleted_prints (print TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
  ALTER TABLE phones ADD COLUMN deletes INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE deleted_evenings (
    at INTEGER NOT NULL,
    room TEXT NOT NULL,
    phone INTEGER,
    since INTEGER NOT NULL,
    until INTEGER NOT NULL
  );`,
  // Test evenings: people score by hand, so their pictures are kept apart from games that a camera scored.
  // - test_rooms: where one is going on. `last`: its last picture, or its start.
  // - test_games: which games were played on one, for pictures that come later.
  // Rooms and games are only here as a print, see hidden().
  `CREATE TABLE test_rooms (room TEXT PRIMARY KEY, last INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE test_games (game TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
  ALTER TABLE evenings ADD COLUMN test INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE deleted_evenings ADD COLUMN test INTEGER NOT NULL DEFAULT 0;`,
];

export interface DiskSpace {
  free: number;
  total: number;
}

export interface TrainingOptions {
  /** A folder of its own, on a disk that survives an update of the server. */
  dir: string;
  /** Without one, nobody gets in. */
  code: string | undefined;
  maxBytes: number;
  /** How much must stay free on the disk; 5 GB or a tenth of it, whichever is more, unless this says otherwise. */
  minFreeBytes?: number;
  now?: () => number;
  /** A game's turns as they are now, or null when it isn't a game of this room, or no longer. */
  turnsOf: (room: string, game: string) => readonly Turn[] | null;
  /** Whether the computer played this turn: none of its darts is in the board. */
  isComputers?: (game: string, turn: number) => boolean;
  diskSpace?: (dir: string) => Promise<DiskSpace>;
}

export type Storage = "ok" | "full" | "disk-full";
export type Saved = "saved" | "full" | "disk-full" | "deleted" | "gone";

export interface EveningInfo {
  id: string;
  from: number;
  to: number;
  pictures: number;
  bytes: number;
  /** In the order they were added; the screens call them A, B and so on. */
  phones: number[];
  testOnly: boolean;
  /** People scored by hand here, so it stays test only. */
  test: boolean;
  going: boolean;
  /** `changed`: a picture or a change of the score came after the last whole download. */
  downloaded: "yes" | "changed" | "no";
}

export interface PhoneInfo {
  id: number;
  addedAt: number;
  /** False once it was removed: then it is only here for its pictures. */
  on: boolean;
  pictures: number;
  last: number | null;
}

const database = (dir: string) => join(dir, "training.db");
/** Whether there are, or were, training pictures here. */
export const hasTraining = (dir: string) => existsSync(database(dir));

const sha256 = (text: string) => createHash("sha256").update(text).digest();
const onDisk = (bytes: number) => Math.ceil(bytes / BLOCK) * BLOCK;
const defaultDiskSpace = async (dir: string): Promise<DiskSpace> => {
  const s = await statfs(dir);
  return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
};

/**
 * The training pictures, with a small database of their own beside them: apart from the games, so that a copy of those
 * never holds pictures, and deleting everything here touches nothing else. Files have random names; what the pictures
 * show is only in the database.
 */
export class TrainingStore {
  private readonly db: DatabaseSync;
  private readonly files: string;
  private readonly maxBytes: number;
  private readonly now: () => number;
  private readonly diskSpace: (dir: string) => Promise<DiskSpace>;
  private readonly codeHash: Buffer | undefined;
  /** Games of which a change couldn't be written down. */
  private readonly missed = new Set<string>();
  /** Of pictures that are being written, so that many at once can't go over the maximum. */
  private reserved = 0;

  constructor(private readonly o: TrainingOptions) {
    this.maxBytes = o.maxBytes;
    this.now = o.now ?? Date.now;
    this.diskSpace = o.diskSpace ?? defaultDiskSpace;
    this.codeHash = o.code === undefined ? undefined : sha256(o.code);
    this.files = join(o.dir, "pictures");
    mkdirSync(this.files, { recursive: true });
    this.db = new DatabaseSync(database(o.dir));
    this.db.exec(
      "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON;",
    );
    const { user_version } = this.db.prepare("PRAGMA user_version").get() as { user_version: number };
    for (let v = user_version; v < MIGRATIONS.length; v++)
      this.transaction(() => this.db.exec(`${MIGRATIONS[v]!} PRAGMA user_version = ${v + 1};`));
    if (o.code !== undefined) this.forgetPhonesOfOldCode(o.code);
    this.repair();
  }

  close(): void {
    this.db.close();
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = work();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private run(sql: string, ...values: SQLInputValue[]): number {
    return Number(this.db.prepare(sql).run(...values).changes);
  }

  private all<T>(sql: string, ...values: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...values) as T[];
  }

  /** With another code, the phones that were let in with the old one are out. Their pictures stay. */
  private forgetPhonesOfOldCode(code: string): void {
    const salt = this.setting("salt") ?? randomBytes(16).toString("hex");
    const check = sha256(salt + code).toString("hex");
    if (this.setting("code") === check) return;
    this.transaction(() => {
      this.run("UPDATE phones SET key_hash = NULL");
      for (const [name, value] of Object.entries({ salt, code: check }))
        this.run(
          "INSERT INTO settings VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
          name,
          value,
        );
    });
  }

  /** After a crash: half-written files go, and so does whatever has no file or no row. */
  private repair(): void {
    const sizes = new Map(
      this.all<{ id: string; size: number }>("SELECT id, size FROM pictures").map((p) => [p.id, p.size]),
    );
    for (const name of readdirSync(this.files)) {
      const id = name.endsWith(".jpg") ? name.slice(0, -4) : "";
      const path = join(this.files, name);
      if (sizes.get(id) === statSync(path).size) sizes.delete(id);
      else rmSync(path, { force: true, recursive: true });
    }
    for (const id of sizes.keys()) this.run("DELETE FROM pictures WHERE id = ?", id);
    this.dropEmptyEvenings();
  }

  /** Forgets which room and games the pictures of a while ago are from. For at the start, and every hour. */
  cleanup(): void {
    try {
      // After this it can't be done any more. Without a code nothing was written down in the meantime.
      this.compareScores();
    } finally {
      this.forgetOldLinks();
    }
  }

  private forgetOldLinks(): void {
    const changes = () => this.all<{ n: number }>("SELECT total_changes() AS n")[0]!.n;
    const start = changes();
    // Nothing older is taken.
    this.run("DELETE FROM deleted_evenings WHERE at < ?", this.now() - LINKED_MS);
    this.run("DELETE FROM deleted_prints WHERE at < ?", this.now() - PRINTS_KEPT_MS);
    this.run("DELETE FROM test_rooms WHERE last < ?", this.now() - LINKED_MS);
    // Longer than its pictures can take: one that is no longer known here would be trained on.
    this.run("DELETE FROM test_games WHERE at < ?", this.now() - 2 * LINKED_MS);
    const old = `SELECT e.id FROM evenings e WHERE e.room IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM pictures p WHERE p.evening = e.id AND p.taken_at > ?)`;
    this.transaction(() => {
      const before = this.now() - LINKED_MS;
      this.run(`UPDATE evening_games SET game = NULL WHERE evening IN (${old})`, before);
      this.run(`UPDATE evenings SET room = NULL WHERE id IN (${old})`, before);
    });
    if (changes() > start) this.emptyLog();
  }

  /** The database's own log still holds what was deleted or forgotten. */
  private emptyLog(): void {
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  isCode(code: string): boolean {
    return this.codeHash !== undefined && timingSafeEqual(sha256(code), this.codeHash);
  }

  /** Lets a phone in. Only the phone gets its key; the server keeps a hash. */
  addPhone(): { id: number; key: string; deletes: number } {
    const key = randomBytes(32).toString("base64url");
    // Not one that a phone had before, also not this one: something from then can still be waiting on it.
    const deletes = this.nextNumber();
    const { lastInsertRowid } = this.db
      .prepare("INSERT INTO phones (key_hash, added_at, deletes) VALUES (?, ?, ?)")
      .run(sha256(key).toString("hex"), this.now(), deletes);
    return { id: Number(lastInsertRowid), key, deletes };
  }

  /** One counter for all phones, that only goes up: no number comes back. */
  private nextNumber(): number {
    return Number(
      this.all<{ value: string }>(
        `INSERT INTO settings VALUES ('deletes', '1')
         ON CONFLICT(name) DO UPDATE SET value = CAST(value AS INTEGER) + 1 RETURNING value`,
      )[0]!.value,
    );
  }

  phoneOf(key: string): number | null {
    const hash = sha256(key).toString("hex");
    return this.all<{ id: number }>("SELECT id FROM phones WHERE key_hash = ?", hash)[0]?.id ?? null;
  }

  /** Its key stops working. Its pictures stay. */
  removePhone(id: number): boolean {
    const removed = this.run("UPDATE phones SET key_hash = NULL WHERE id = ? AND key_hash IS NOT NULL", id) > 0;
    this.dropGonePhones();
    return removed;
  }

  private used(): number {
    const { bytes } = this.all<{ bytes: number }>(
      `SELECT COALESCE(SUM((size + ${BLOCK - 1}) / ${BLOCK} * ${BLOCK}), 0) AS bytes FROM pictures`,
    )[0]!;
    const { page_count } = this.db.prepare("PRAGMA page_count").get() as { page_count: number };
    const { page_size } = this.db.prepare("PRAGMA page_size").get() as { page_size: number };
    return bytes + page_count * page_size;
  }

  private async diskIsFull(): Promise<boolean> {
    const { free, neededFree } = await this.disk();
    return free < neededFree;
  }

  /** The disk these pictures are on, and how much must stay free on it. */
  async disk(): Promise<DiskSpace & { neededFree: number }> {
    const { free, total } = await this.diskSpace(this.o.dir);
    return { free, total, neededFree: this.o.minFreeBytes ?? Math.max(MIN_FREE_BYTES, total * MIN_FREE_PART) };
  }

  /** Whether there is room for more pictures. */
  async storage(): Promise<Storage> {
    // Room for one large picture: otherwise it would say "ok" and refuse the next one.
    if (this.used() + 500_000 > this.maxBytes) return "full";
    return (await this.diskIsFull()) ? "disk-full" : "ok";
  }

  async save(
    phone: number,
    info: TrainingPicture,
    jpeg: { data: Buffer; width: number; height: number },
    /** When the phone started sending it. */
    from: number,
  ): Promise<Saved> {
    const turnsNow = () => this.o.turnsOf(info.room, info.game);
    if (!turnsNow() || this.o.isComputers?.(info.game, info.turn)) return "gone";
    const bytes = onDisk(jpeg.data.length);
    if (this.used() + this.reserved + bytes > this.maxBytes) return "full";
    const id = randomBytes(16).toString("hex");
    const path = join(this.files, `${id}.jpg`);
    const part = join(this.files, `${id}.part`);
    this.reserved += bytes;
    try {
      if (await this.diskIsFull()) return "disk-full";
      await writeFile(part, jpeg.data, { flag: "wx" });
      await rename(part, path);
      const taken = from - info.age;
      // Two pictures of a camera are never the same to the last byte: this one is sent again, because the phone never
      // heard that it arrived. Stored twice, it could be deleted once.
      const print = createHash("sha256").update(jpeg.data).digest("base64url");
      const known = this.all("SELECT 1 FROM pictures WHERE print = ?", print).length > 0;
      if (known || this.isDeleted(phone, info, taken, print) || !this.isOn(phone)) {
        await rm(path, { force: true });
        return known ? "saved" : "deleted";
      }
      // Not from before the file was written: until the game has a picture, its changes aren't written down.
      const turns = turnsNow();
      if (!turns) {
        await rm(path, { force: true });
        return "gone";
      }
      this.insert(id, phone, info, jpeg, { turns, taken, print });
      return "saved";
    } catch (e) {
      await Promise.all([part, path].map((p) => rm(p, { force: true }).catch(() => undefined)));
      throw e;
    } finally {
      this.reserved -= bytes;
    }
  }

  /** This phone's number: a picture with another one can be from before a delete. */
  deletesOf(phone: number): number {
    return this.all<{ deletes: number }>("SELECT deletes FROM phones WHERE id = ?", phone)[0]?.deletes ?? 0;
  }

  /** See TestEvenings in hub.ts. Not with another code, or without one: then the room's print is another one. */
  testEvening(room: string): "on" | "old" | null {
    const [test] = this.all<{ last: number }>("SELECT last FROM test_rooms WHERE room = ?", this.hidden(room));
    return test ? (this.now() - test.last < TEST_ENDS_MS ? "on" : "old") : null;
  }

  turnTestEvening(room: string, on: boolean): void {
    if (on) this.run("INSERT OR REPLACE INTO test_rooms VALUES (?, ?)", this.hidden(room), this.now());
    else this.run("DELETE FROM test_rooms WHERE room = ?", this.hidden(room));
  }

  /** This game is played on a test evening. */
  testGame(game: string): void {
    this.run("INSERT OR REPLACE INTO test_games VALUES (?, ?)", this.hidden(game), this.now());
  }

  isTest(game: string): boolean {
    return this.all("SELECT 1 FROM test_games WHERE game = ?", this.hidden(game)).length > 0;
  }

  private isDeleted(phone: number, info: TrainingPicture, taken: number, print: string): boolean {
    const { room, game, deletes } = info;
    if (deletes !== this.deletesOf(phone)) return true;
    if (this.all("SELECT 1 FROM deleted_prints WHERE print = ?", print).length > 0) return true;
    return (
      this.all(
        `SELECT 1 FROM deleted_evenings
         WHERE room = ? AND test = ? AND (phone IS NULL OR phone = ?)
           AND ? BETWEEN since AND until + ${DELETE_MARGIN_MS}`,
        ...[this.hidden(room), Number(this.isTest(game)), phone, taken],
      ).length > 0
    );
  }

  /** To know a room or a game again without its code in the file, or anything there to find it with. */
  private hidden(id: string): string {
    return sha256(`${this.setting("salt") ?? ""} ${this.o.code ?? ""} ${id}`).toString("base64url");
  }

  private setting(name: string): string | undefined {
    return this.all<{ value: string }>("SELECT value FROM settings WHERE name = ?", name)[0]?.value;
  }

  private isOn(phone: number): boolean {
    return this.all("SELECT 1 FROM phones WHERE id = ? AND key_hash IS NOT NULL", phone).length > 0;
  }

  private insert(
    id: string,
    phone: number,
    info: TrainingPicture,
    jpeg: { data: Buffer; width: number; height: number },
    { turns, taken: at, print }: { turns: readonly Turn[]; taken: number; print: string },
  ) {
    const { room, game, turn, dart, why, age: _, deletes: __, ...seen } = info;
    // Whole seconds are enough, and say less.
    const taken = Math.floor(at / 1000) * 1000;
    this.transaction(() => {
      const test = Number(this.isTest(game));
      const evening = this.eveningOf(room, taken, test);
      if (test) this.run("UPDATE test_rooms SET last = MAX(last, ?) WHERE room = ?", taken, this.hidden(room));
      this.run(
        "INSERT INTO pictures VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ...[id, evening, phone, this.gameNumber(evening, game, turns), turn, dart ?? null, why, taken],
        ...[jpeg.data.length, jpeg.width, jpeg.height, JSON.stringify(seen), print],
      );
      this.changed(evening);
    });
  }

  /** The room's evening at that time, or a new one. A test evening is always one of its own. */
  private eveningOf(room: string, taken: number, test: number): string {
    const [evening] = this.all<{ id: string }>(
      `SELECT e.id FROM evenings e JOIN pictures p ON p.evening = e.id WHERE e.room = ? AND e.test = ?
       GROUP BY e.id HAVING ? BETWEEN MIN(p.taken_at) - ${EVENING_GAP_MS} AND MAX(p.taken_at) + ${EVENING_GAP_MS}
       ORDER BY MAX(p.taken_at) DESC LIMIT 1`,
      room,
      test,
      taken,
    );
    if (evening) return evening.id;
    const id = randomBytes(6).toString("hex");
    this.run("INSERT INTO evenings (id, room, test, test_only) VALUES (?, ?, ?, ?)", id, room, test, test);
    return id;
  }

  /** Games are only numbered: 1 for the first of the evening that has a picture. */
  private gameNumber(evening: string, game: string, turns: readonly Turn[]): number {
    const known = this.all<{ number: number }>(
      "SELECT number FROM evening_games WHERE evening = ? AND game = ?",
      evening,
      game,
    )[0];
    if (known) return known.number;
    const { next } = this.all<{ next: number }>(
      "SELECT COALESCE(MAX(number), 0) + 1 AS next FROM evening_games WHERE evening = ?",
      evening,
    )[0]!;
    this.run("INSERT INTO evening_games VALUES (?, ?, ?)", evening, next, game);
    // What was thrown before this picture. From here on every change is written down.
    this.updateVisits(evening, next, turns, { byPerson: false, followed: false });
    return next;
  }

  /** The score of a game changed. Does nothing for a game without pictures. */
  scoreChanged({ game, turns, byPerson }: { game: string; turns: readonly Turn[]; byPerson: boolean }): void {
    try {
      const at = this.all<{ evening: string; number: number }>(
        "SELECT evening, number FROM evening_games WHERE game = ?",
        game,
      );
      if (at.length === 0) return;
      const followed = !this.missed.has(game);
      this.transaction(() => {
        for (const { evening, number } of at) this.updateVisits(evening, number, turns, { byPerson, followed });
      });
      this.missed.delete(game);
    } catch (e) {
      this.missed.add(game);
      throw e;
    }
  }

  /**
   * Looks for changes that were never written down, in one evening or in all: made while there was no code, or when
   * writing failed. Only for as long as it is known which games the pictures are from.
   */
  compareScores(evening?: string): void {
    const games = this.all<{ evening: string; number: number; game: string; room: string }>(
      `SELECT g.evening, g.number, g.game, e.room FROM evening_games g JOIN evenings e ON e.id = g.evening
       WHERE g.game IS NOT NULL AND e.room IS NOT NULL AND (?1 IS NULL OR e.id = ?1)`,
      evening ?? null,
    );
    for (const g of games) {
      const turns = this.o.turnsOf(g.room, g.game);
      if (turns)
        this.transaction(() => this.updateVisits(g.evening, g.number, turns, { byPerson: false, followed: false }));
    }
  }

  /** `followed`: this is the only change since the last one. Otherwise nobody knows what happened to what differs. */
  private updateVisits(
    evening: string,
    game: number,
    turns: readonly Turn[],
    { byPerson, followed }: { byPerson: boolean; followed: boolean },
  ): void {
    let changes = 0;
    const known = new Map(
      this.all<{ turn: number; darts: string }>(
        "SELECT turn, darts FROM visits WHERE evening = ? AND game = ?",
        evening,
        game,
      ).map((v) => [v.turn, v.darts]),
    );
    turns.forEach((turn, i) => {
      const darts = JSON.stringify(turn);
      const before = known.get(i);
      if (before === darts || (before === undefined && darts === "[]")) return;
      changes += this.run(
        `INSERT INTO visits VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT DO UPDATE SET darts = excluded.darts, camera = COALESCE(camera, excluded.camera),
           complete = MIN(complete, excluded.complete)`,
        ...[evening, game, i, darts, byPerson ? (before ?? "[]") : null, followed ? 1 : 0],
      );
    });
    // Turns that were undone. Remembered for good: their pictures are from before, whatever is thrown in them next.
    const undone = [evening, game, turns.length];
    changes += this.run(
      `UPDATE visits SET darts = '[]', complete = 0
       WHERE evening = ? AND game = ? AND turn >= ? AND (complete = 1 OR darts <> '[]')`,
      ...undone,
    );
    changes += this.run(
      `INSERT OR IGNORE INTO visits SELECT DISTINCT evening, game, turn, '[]', NULL, 0 FROM pictures
       WHERE evening = ? AND game = ? AND turn >= ?`,
      ...undone,
    );
    if (changes > 0) this.changed(evening);
  }

  private changed(evening: string): void {
    this.run("UPDATE evenings SET version = version + 1 WHERE id = ?", evening);
  }

  /** For `downloaded`, once the whole file has gone out. */
  versionOf(evening: string): number {
    return this.all<{ version: number }>("SELECT version FROM evenings WHERE id = ?", evening)[0]?.version ?? 0;
  }

  setDownloaded(evening: string, version: number): void {
    this.run("UPDATE evenings SET downloaded = ? WHERE id = ?", version, evening);
  }

  /** Everything about one evening. */
  evening(id: string): StoredEvening | null {
    const info = this.evenings().find((e) => e.id === id);
    if (!info) return null;
    const pictures = this.all<Omit<StoredPicture, "board"> & { seen: string }>(
      `SELECT id, phone, game, turn, dart, why, taken_at AS takenAt, width, height, seen FROM pictures
       WHERE evening = ? ORDER BY taken_at, rowid`,
      id,
    ).map(({ seen, ...p }) => ({ ...p, ...(JSON.parse(seen) as Pick<StoredPicture, "board">) }));
    const visits = this.all<{ game: number; turn: number; darts: string; camera: string | null; complete: number }>(
      "SELECT game, turn, darts, camera, complete FROM visits WHERE evening = ? ORDER BY game, turn",
      id,
    ).map((v) => ({
      ...v,
      darts: JSON.parse(v.darts) as Turn,
      camera: v.camera === null ? null : (JSON.parse(v.camera) as Turn),
      complete: v.complete === 1,
    }));
    return { id, from: info.from, testOnly: info.testOnly, phones: info.phones, pictures, visits };
  }

  /** How much a download of this evening, or of everything, is. */
  sizeOf(evening?: string): { pictures: number; bytes: number } {
    return this.all<{ pictures: number; bytes: number }>(
      "SELECT COUNT(*) AS pictures, COALESCE(SUM(size), 0) AS bytes FROM pictures WHERE ?1 IS NULL OR evening = ?1",
      evening ?? null,
    )[0]!;
  }

  /** A picture's file, or null when there is no such picture. */
  async file(id: string): Promise<Buffer | null> {
    if (this.all("SELECT 1 FROM pictures WHERE id = ?", id).length === 0) return null;
    return readFile(join(this.files, `${id}.jpg`)).catch(() => null);
  }

  evenings(): EveningInfo[] {
    const rows = this.all<{
      id: string;
      test_only: number;
      test: number;
      downloaded: EveningInfo["downloaded"];
      from: number;
      to: number;
      pictures: number;
      bytes: number;
    }>(
      `SELECT e.id, e.test_only, e.test, CASE e.downloaded WHEN e.version THEN 'yes' WHEN -1 THEN 'no' ELSE 'changed' END AS downloaded, MIN(p.taken_at) AS "from", MAX(p.taken_at) AS "to", COUNT(*) AS pictures,
         SUM(p.size) AS bytes FROM evenings e JOIN pictures p ON p.evening = e.id GROUP BY e.id ORDER BY "from" DESC`,
    );
    return rows.map(({ test_only, test, ...e }) => ({
      ...e,
      phones: this.all<{ phone: number }>(
        "SELECT DISTINCT phone FROM pictures WHERE evening = ? ORDER BY phone",
        e.id,
      ).map((p) => p.phone),
      testOnly: test_only === 1,
      test: test === 1,
      going: this.now() - e.to < EVENING_GAP_MS,
    }));
  }

  phones(): PhoneInfo[] {
    return this.all<Omit<PhoneInfo, "on"> & { on: number }>(
      `SELECT f.id, f.added_at AS addedAt, f.key_hash IS NOT NULL AS "on", COUNT(p.id) AS pictures,
         MAX(p.taken_at) AS last FROM phones f LEFT JOIN pictures p ON p.phone = f.id GROUP BY f.id ORDER BY f.id`,
    ).map((p) => ({ ...p, on: p.on === 1 }));
  }

  usage(): { used: number; max: number } {
    return { used: this.used(), max: this.maxBytes };
  }

  /** `fixed`: a real test evening. Its pictures in the training would make the test worth nothing. */
  setTestOnly(evening: string, testOnly: boolean): "done" | "gone" | "fixed" {
    const [e] = this.all<{ test: number }>("SELECT test FROM evenings WHERE id = ?", evening);
    if (!e) return "gone";
    if (e.test && !testOnly) return "fixed";
    this.run("UPDATE evenings SET test_only = ? WHERE id = ?", testOnly ? 1 : 0, evening);
    return "done";
  }

  /** Deletes the pictures that fit all that is given, and returns how many: with nothing given, all of them. */
  async delete(which: { id?: string; evening?: string; phone?: number } = {}): Promise<number> {
    const parts = Object.entries(which).filter(([, v]) => v !== undefined);
    const where = parts.length ? `WHERE ${parts.map(([k]) => `${k} = ?`).join(" AND ")}` : "";
    const values = parts.map(([, v]) => v as SQLInputValue);
    // Not a number: nothing fits it, and for SQLite it would be the same as not given.
    if (Number.isNaN(which.phone)) return 0;
    const ids = this.transaction(() => {
      this.rememberDelete(which);
      this.run(
        `INSERT INTO deleted_prints SELECT DISTINCT print, ? FROM pictures ${where ? `${where} AND` : "WHERE"} print IS NOT NULL
         ON CONFLICT DO UPDATE SET at = excluded.at`,
        ...[this.now(), ...values],
      );
      const found = this.all<{ id: string }>(`SELECT id FROM pictures ${where}`, ...values);
      this.run(`DELETE FROM pictures ${where}`, ...values);
      this.dropEmptyEvenings();
      return found.map((p) => p.id);
    });
    this.dropGonePhones();
    // One that can't be removed now goes at the next start, because it has no row any more.
    await Promise.all(ids.map((id) => rm(join(this.files, `${id}.jpg`), { force: true }).catch(() => undefined)));
    if (ids.length > 0) this.emptyLog();
    return ids.length;
  }

  /** For what is still on its way, or waits on a phone. */
  private rememberDelete({ id, evening, phone }: { id?: string; evening?: string; phone?: number }): void {
    if (id !== undefined) return;
    if (evening === undefined) {
      this.run("UPDATE phones SET deletes = ?1 WHERE ?2 IS NULL OR id = ?2", this.nextNumber(), phone ?? null);
      return;
    }
    const [e] = this.all<{ room: string; test: number; since: number; until: number }>(
      `SELECT e.room, e.test, MIN(p.taken_at) - ${EVENING_GAP_MS} AS since, MAX(p.taken_at) + ${EVENING_GAP_MS} AS until
       FROM evenings e JOIN pictures p ON p.evening = e.id WHERE e.id = ? AND e.room IS NOT NULL GROUP BY e.id`,
      evening,
    );
    // Without a room its pictures are too old to be sent.
    if (!e) return;
    // The same evening again, for one phone after another or because more came in: one row is enough.
    const about = [this.hidden(e.room), e.test, phone ?? null, e.since, Math.min(e.until, this.now())];
    this.run(
      "DELETE FROM deleted_evenings WHERE room = ? AND test = ? AND phone IS ? AND since >= ? AND until <= ?",
      ...about,
    );
    this.run(
      "INSERT INTO deleted_evenings (at, room, test, phone, since, until) VALUES (?, ?, ?, ?, ?, ?)",
      this.now(),
      ...about,
    );
  }

  private dropEmptyEvenings(): void {
    this.run("DELETE FROM evenings WHERE id NOT IN (SELECT evening FROM pictures)");
  }

  /** A removed phone is only remembered for as long as it has pictures. */
  private dropGonePhones(): void {
    this.run("DELETE FROM phones WHERE key_hash IS NULL AND id NOT IN (SELECT phone FROM pictures)");
  }
}
