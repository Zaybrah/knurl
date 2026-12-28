import type { TrainingPicture } from "@knurl/protocol/training";
import type { CleanLog, TrainingLog } from "@knurl/protocol/training-log";
import type { Turn } from "@knurl/rules";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { readFile, rename, rm, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import type { StoredEvening, StoredLog, StoredPicture } from "./export";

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
/** How long a link for another phone works. */
export const LINK_WORKS_MS = 48 * HOUR;
/** How long the phone that used it can ask again, when the answer got lost. */
const LINK_AGAIN_MS = 10 * 60_000;
/** Without a picture for this long, a test evening ends once no game is going on. */
const TEST_ENDS_MS = 2 * HOUR;
/** The most log of one phone in one game: more than ten hours of a real one. */
export const LOG_PER_GAME_BYTES = 50_000_000;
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
  // Camera logs, in parts. An evening is there for as long as it has a picture or a part of a log: `kept` is both.
  // - `size`: of the file, and `bytes`: of the lines in it, which the file has smaller.
  // - `clock`: what the phone's clock said at the first line, and `behind`: how far it was behind this server's.
  `CREATE TABLE logs (
    id TEXT PRIMARY KEY,
    evening TEXT NOT NULL REFERENCES evenings(id) ON DELETE CASCADE,
    phone INTEGER NOT NULL REFERENCES phones(id),
    game INTEGER NOT NULL,
    taken_at INTEGER NOT NULL,
    size INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    lines INTEGER NOT NULL,
    left_out INTEGER NOT NULL,
    clock INTEGER NOT NULL,
    behind INTEGER NOT NULL,
    print TEXT NOT NULL
  );
  CREATE INDEX logs_evening ON logs(evening, taken_at);
  CREATE INDEX logs_phone ON logs(phone);
  CREATE INDEX logs_print ON logs(print);
  CREATE VIEW kept AS
    SELECT evening, phone, taken_at, size, print FROM pictures
    UNION ALL SELECT evening, phone, taken_at, size, print FROM logs;`,
  // For copies elsewhere: what was deleted on purpose, apart from what this server may have lost.
  // - `removed`: how many pictures and parts of logs of an evening.
  // - gone: evenings of which nothing is left. `copies`: whether their copies have to go too.
  // - taken_back: how often all of a phone was deleted from an evening, or, with 0 as the phone, a single picture.
  `ALTER TABLE evenings ADD COLUMN removed INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE gone (evening TEXT PRIMARY KEY, at INTEGER NOT NULL, copies INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE taken_back (
    evening TEXT NOT NULL,
    phone INTEGER NOT NULL,
    times INTEGER NOT NULL,
    PRIMARY KEY (evening, phone)
  ) WITHOUT ROWID;`,
  // Another phone, turned on with a link instead of the code.
  // - links: one at a time, as a print. `phone`: who used it, for when that phone asks again.
  // - `allows`: whether the phone's user lets it be trained on. Someone with the code turned the others on, and does.
  // - `strict`: the owner of the server wants it only for testing.
  `CREATE TABLE links (
    hash TEXT PRIMARY KEY,
    until INTEGER NOT NULL,
    phone INTEGER REFERENCES phones(id) ON DELETE CASCADE,
    used_at INTEGER
  ) WITHOUT ROWID;
  ALTER TABLE phones ADD COLUMN link INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE phones ADD COLUMN allows INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE phones ADD COLUMN strict INTEGER NOT NULL DEFAULT 0;`,
  // So that someone's delete, or no, also reaches what isn't on this server any more.
  // - `off_key`: of a phone that was stopped or removed. With it, it can only ask what is left of it, and delete that.
  // - `downloaded`: something of the phone was in a download, ever.
  // - copied: which phones were in the downloads of an evening, until that phone's part is deleted.
  // - lost: evenings with a copy that are gone here, while nobody deleted them.
  `ALTER TABLE phones ADD COLUMN off_key TEXT;
  CREATE UNIQUE INDEX phones_off_key ON phones(off_key);
  ALTER TABLE phones ADD COLUMN downloaded INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE copied (evening TEXT NOT NULL, phone INTEGER NOT NULL, PRIMARY KEY (evening, phone)) WITHOUT ROWID;
  CREATE INDEX copied_phone ON copied(phone);
  CREATE TABLE lost (evening TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
  INSERT INTO copied SELECT DISTINCT k.evening, k.phone FROM kept k JOIN evenings e ON e.id = k.evening WHERE e.downloaded >= 0;
  UPDATE phones SET downloaded = 1 WHERE id IN (SELECT phone FROM copied);`,
];
/** What of a phone is never trained on. */
const ONLY_TESTS = "(strict = 1 OR allows = 0)";
/**
 * Both that can be on the shelf: the table with its folder, and how its files end. Each has a folder of its own: a server
 * from before the logs deletes everything between the pictures that it doesn't know.
 */
const SHELF = [
  { table: "pictures", end: ".jpg" },
  { table: "logs", end: ".log.gz" },
] as const;
type Kind = (typeof SHELF)[number];
const [PICTURES, LOGS] = SHELF;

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
  /**
   * A game's turns as they are now, or null when it isn't a game of this room, or no longer. In a match between two homes
   * `room` also says which board (see placeOf), and the turns of the other one are empty.
   */
  turnsOf: (room: string, game: string) => readonly Turn[] | null;
  /** Whether this turn was played at another board than this one. */
  isElsewhere?: (game: string, turn: number, board: number | undefined) => boolean;
  /** Whether the computer played this turn: none of its darts is in the board. */
  isComputers?: (game: string, turn: number) => boolean;
  diskSpace?: (dir: string) => Promise<DiskSpace>;
}

/**
 * Where a phone is: its room, and in a match between two homes the board as well. What belongs to a room here belongs to a
 * place, so each board has evenings of its own.
 */
export const placeOf = ({ room, atBoard }: { room: string; atBoard?: number | undefined }) =>
  atBoard === undefined ? room : `${room}/${atBoard}`;
export const inPlace = (place: string): { room: string; board: number | undefined } => {
  const [room, board] = place.split("/");
  return { room: room!, board: board === undefined ? undefined : Number(board) };
};

export type Storage = "ok" | "full" | "disk-full";
/** `enough`: the most log of a game. */
export type Saved = "saved" | "full" | "disk-full" | "deleted" | "gone" | "enough";

export interface EveningInfo {
  id: string;
  /**
   * Goes up with each picture, log or change of the score, and when something of it is only for testing from now on, or no
   * longer. Not when something is deleted.
   */
  version: number;
  /** How many pictures and parts of logs there are, and how many were deleted on purpose. */
  files: number;
  removed: number;
  takenBack: TakenBack[];
  from: number;
  to: number;
  pictures: number;
  /** Of the pictures. */
  bytes: number;
  /** How much each phone's camera log is, for the phones that sent one. */
  logs: { phone: number; bytes: number }[];
  /** In the order they were added; the screens call them A, B and so on. */
  phones: number[];
  /** Those of which nothing may be trained on, whatever `testOnly` says. */
  testPhones: number[];
  /** What the owner of the server chose for the evening. */
  testOnly: boolean;
  /** People scored by hand here, so it stays test only. */
  test: boolean;
  going: boolean;
  /** `changed`: a picture, a log or a change of the score came after the last whole download. */
  downloaded: "yes" | "changed" | "no";
}

/**
 * An evening of which everything was deleted on purpose. `copies`: those have to go too, because it was about someone's
 * pictures. Not when the owner of the server deleted whole evenings: that is also how he makes room.
 */
export interface GoneEvening {
  id: string;
  copies: boolean;
  /** Nobody deleted it: this server lost it. */
  lost: boolean;
  takenBack: TakenBack[];
}

/**
 * How often everything of a phone was deleted from an evening, or with 0 as the phone a single picture. A copy from before
 * the last time still has it.
 */
export interface TakenBack {
  phone: number;
  times: number;
}

export interface PhoneInfo {
  id: number;
  addedAt: number;
  /** False once it was stopped or removed: then it is only here for its pictures and logs, or for copies of them. */
  on: boolean;
  pictures: number;
  last: number | null;
  /** When the last part of its camera log was made. */
  lastLog: number | null;
  /** It was turned on with a link, by someone without the code. */
  link: boolean;
  /** Whether its user lets it be trained on. */
  allows: boolean;
  /** The owner of the server wants it only for testing, whatever its user allows. */
  strict: boolean;
  /** Its pictures and logs are never trained on: for either of the two. */
  testOnly: boolean;
}

const database = (dir: string) => join(dir, "training.db");
/** Whether there are, or were, training pictures here. */
export const hasTraining = (dir: string) => existsSync(database(dir));

const [zipped, unzipped] = [promisify(gzip), promisify(gunzip)];
const sha256 = (text: string) => createHash("sha256").update(text).digest();
const onDisk = (bytes: number) => Math.ceil(bytes / BLOCK) * BLOCK;
const defaultDiskSpace = async (dir: string): Promise<DiskSpace> => {
  const s = await statfs(dir);
  return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
};

/**
 * The training pictures and camera logs, with a small database of their own beside them: apart from the games, so that a
 * copy of those never holds pictures, and deleting everything here touches nothing else. Files have random names; what
 * the pictures show is only in the database.
 */
export class TrainingStore {
  private readonly db: DatabaseSync;
  private readonly maxBytes: number;
  private readonly now: () => number;
  private readonly diskSpace: (dir: string) => Promise<DiskSpace>;
  private readonly codeHash: Buffer | undefined;
  /** Games of which a change couldn't be written down. */
  private readonly missed = new Set<string>();
  /** Of files that are being written, so that many at once can't go over the maximum. */
  private reserved = 0;

  constructor(private readonly o: TrainingOptions) {
    this.maxBytes = o.maxBytes;
    this.now = o.now ?? Date.now;
    this.diskSpace = o.diskSpace ?? defaultDiskSpace;
    this.codeHash = o.code === undefined ? undefined : sha256(o.code);
    for (const { table } of SHELF) mkdirSync(join(o.dir, table), { recursive: true });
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
      this.run("UPDATE phones SET off_key = key_hash, key_hash = NULL WHERE key_hash IS NOT NULL");
      this.run("DELETE FROM links");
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
    for (const { table, end } of SHELF) {
      const sizes = new Map(
        this.all<{ id: string; size: number }>(`SELECT id, size FROM ${table}`).map((k) => [k.id, k.size]),
      );
      const folder = join(this.o.dir, table);
      for (const name of readdirSync(folder)) {
        const id = name.endsWith(end) ? name.slice(0, -end.length) : "";
        const path = join(folder, name);
        if (sizes.get(id) === statSync(path).size) sizes.delete(id);
        else rmSync(path, { force: true, recursive: true });
      }
      if (sizes.size === 0) continue;
      this.transaction(() => {
        for (const id of sizes.keys()) this.run(`DELETE FROM ${table} WHERE id = ?`, id);
      });
    }
    this.dropEmptyEvenings();
  }

  private path({ table, end }: Kind, id: string): string {
    return join(this.o.dir, table, `${id}${end}`);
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
    this.dropOldLinks();
    // Nothing older is taken.
    this.run("DELETE FROM deleted_evenings WHERE at < ?", this.now() - LINKED_MS);
    this.run("DELETE FROM deleted_prints WHERE at < ?", this.now() - PRINTS_KEPT_MS);
    // Not while a phone's part of the copy can still be deleted.
    for (const table of ["gone", "lost"])
      this.run(
        `DELETE FROM ${table} WHERE at < ? AND evening NOT IN (SELECT evening FROM copied)`,
        this.now() - PRINTS_KEPT_MS,
      );
    this.run(
      `DELETE FROM taken_back WHERE evening NOT IN
         (SELECT evening FROM gone UNION SELECT evening FROM lost UNION SELECT id FROM evenings)`,
    );
    this.run("DELETE FROM test_rooms WHERE last < ?", this.now() - LINKED_MS);
    // Longer than its pictures can take: one that is no longer known here would be trained on.
    this.run("DELETE FROM test_games WHERE at < ?", this.now() - 2 * LINKED_MS);
    const old = `SELECT e.id FROM evenings e WHERE e.room IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM kept k WHERE k.evening = e.id AND k.taken_at > ?)`;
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

  /**
   * Lets a phone in. Only the phone has its key; the server keeps a hash. `key`: the one it had when it was on before.
   */
  addPhone(key = randomBytes(32).toString("base64url")): { id: number; key: string; deletes: number; link: boolean } {
    return this.transaction(() => {
      const phone = this.letIn(key);
      return { ...phone, key, link: this.all("SELECT 1 FROM phones WHERE id = ? AND link = 1", phone.id).length > 0 };
    });
  }

  /**
   * A new phone, or one that was on before, by its key. That stays the same phone: so all it ever sent can be deleted
   * from it, and what its user and the owner chose for it stays.
   */
  private letIn(key: string): { id: number; deletes: number } {
    const print = sha256(key).toString("hex");
    const known = this.phoneOf(key) ?? this.phoneOf(key, "off");
    // Not one that a phone had before, also not this one: something from then can still be waiting on it.
    const deletes = this.nextNumber();
    if (known === null) {
      const { lastInsertRowid } = this.db
        .prepare("INSERT INTO phones (key_hash, added_at, deletes) VALUES (?, ?, ?)")
        .run(print, this.now(), deletes);
      return { id: Number(lastInsertRowid), deletes };
    }
    this.run(
      "UPDATE phones SET key_hash = ?, off_key = NULL, added_at = ?, deletes = ? WHERE id = ?",
      ...[print, this.now(), deletes, known],
    );
    return { id: known, deletes };
  }

  /** For one other phone, in the place of a link that waits. Only its print is kept, so it can be seen once. */
  makeLink(): { token: string; until: number; replaced: boolean } {
    const token = randomBytes(32).toString("base64url");
    const until = this.now() + LINK_WORKS_MS;
    return this.transaction(() => {
      const replaced = this.cancelLink();
      this.run("INSERT INTO links (hash, until) VALUES (?, ?)", sha256(token).toString("hex"), until);
      return { token, until, replaced };
    });
  }

  /** The link that waits to be used. */
  link(): { until: number } | null {
    return (
      this.all<{ until: number }>("SELECT until FROM links WHERE phone IS NULL AND until > ?", this.now())[0] ?? null
    );
  }

  cancelLink(): boolean {
    const waits = this.link() !== null;
    this.run("DELETE FROM links WHERE phone IS NULL");
    return waits;
  }

  private dropOldLinks(): void {
    this.run(
      "DELETE FROM links WHERE (phone IS NULL AND until <= ?) OR used_at <= ?",
      this.now(),
      this.now() - LINK_AGAIN_MS,
    );
  }

  /** Whether a phone could be turned on with it. Asking doesn't use it up. */
  linkWorks(token: string): boolean {
    return (
      this.all(
        "SELECT 1 FROM links WHERE hash = ? AND phone IS NULL AND until > ?",
        sha256(token).toString("hex"),
        this.now(),
      ).length > 0
    );
  }

  /**
   * Lets a phone in with a link, which is used up then. The phone chose `key` itself. So when it didn't get the answer it
   * asks again with the same one, and nobody else can. A phone that was on before uses its key from then. Null when the
   * link doesn't work, or no longer.
   */
  addPhoneByLink(token: string, key: string, allows: boolean): { id: number; deletes: number } | null {
    const [hash, print] = [sha256(token).toString("hex"), sha256(key).toString("hex")];
    return this.transaction(() => {
      this.dropOldLinks();
      if (this.linkWorks(token)) {
        const phone = this.letIn(key);
        // The link's user decides from now on, also about what this phone sent before.
        this.mark(phone.id, "UPDATE phones SET link = 1, allows = ? WHERE id = ?", allows);
        this.run("UPDATE links SET phone = ?, used_at = ? WHERE hash = ?", phone.id, this.now(), hash);
        return phone;
      }
      const [again] = this.all<{ id: number; deletes: number }>(
        "SELECT p.id, p.deletes FROM links l JOIN phones p ON p.id = l.phone WHERE l.hash = ? AND p.key_hash = ?",
        hash,
        print,
      );
      // Only stricter: this can be an old request that comes in late, after its user said no.
      if (again && !allows) this.run("UPDATE phones SET allows = 0 WHERE id = ?", again.id);
      return again ?? null;
    });
  }

  /** The phone's own user says whether it may be trained on. Not for a phone that was turned on with the code. */
  setAllows(phone: number, allows: boolean): boolean {
    return this.transaction(() => this.mark(phone, "UPDATE phones SET allows = ? WHERE id = ? AND link = 1", allows));
  }

  /**
   * The owner's own choice, apart from what the phone's user allows: only when both are fine with it is it trained on. So
   * the owner can be stricter, and never looser. False when there is no such phone.
   */
  setPhoneTestOnly(phone: number, testOnly: boolean): boolean {
    return this.transaction(() => this.mark(phone, "UPDATE phones SET strict = ? WHERE id = ?", testOnly));
  }

  /** Its evenings are changed when that makes a difference: a download from before has it in the other folder. */
  private mark(phone: number, sql: string, on: boolean): boolean {
    const isTest = () => this.all(`SELECT 1 FROM phones WHERE id = ? AND ${ONLY_TESTS}`, phone).length > 0;
    const before = isTest();
    const found = this.run(sql, Number(on), phone) > 0;
    if (isTest() !== before)
      this.run(
        "UPDATE evenings SET version = version + 1 WHERE test_only = 0 AND id IN (SELECT evening FROM kept WHERE phone = ?)",
        phone,
      );
    return found;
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

  /** "off": of a phone that was stopped or removed. With that key it may only do what `left` and `delete` do. */
  phoneOf(key: string, state: "on" | "off" = "on"): number | null {
    const column = state === "on" ? "key_hash" : "off_key";
    const hash = sha256(key).toString("hex");
    return this.all<{ id: number }>(`SELECT id FROM phones WHERE ${column} = ?`, hash)[0]?.id ?? null;
  }

  /** What there is of a phone: on this server, and in copies that a script fetched and can still delete. */
  left(phone: number): { on: boolean; server: boolean; copies: boolean } {
    const some = (table: string) => this.all(`SELECT 1 FROM ${table} WHERE phone = ? LIMIT 1`, phone).length > 0;
    return { on: this.isOn(phone), server: some("kept"), copies: some("copied") };
  }

  /** It can't send anything any more. Its pictures stay, and its key is only good to ask about them and delete them. */
  removePhone(id: number): boolean {
    const removed =
      this.run("UPDATE phones SET off_key = key_hash, key_hash = NULL WHERE id = ? AND key_hash IS NOT NULL", id) > 0;
    this.dropGonePhones();
    return removed;
  }

  private used(): number {
    const { bytes } = this.all<{ bytes: number }>(
      `SELECT COALESCE(SUM((size + ${BLOCK - 1}) / ${BLOCK} * ${BLOCK}), 0) AS bytes FROM kept`,
    )[0]!;
    const { page_count } = this.db.prepare("PRAGMA page_count").get() as { page_count: number };
    const { page_size } = this.db.prepare("PRAGMA page_size").get() as { page_size: number };
    return bytes + page_count * page_size;
  }

  private async diskIsFull(): Promise<boolean> {
    const { free, neededFree } = await this.disk();
    return free < neededFree;
  }

  /** The disk all this is on, and how much must stay free on it. */
  async disk(): Promise<DiskSpace & { neededFree: number }> {
    const { free, total } = await this.diskSpace(this.o.dir);
    return { free, total, neededFree: this.o.minFreeBytes ?? Math.max(MIN_FREE_BYTES, total * MIN_FREE_PART) };
  }

  /** Whether there is room for more. */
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
    if (this.o.isComputers?.(info.game, info.turn)) return "gone";
    if (this.o.isElsewhere?.(info.game, info.turn, info.atBoard)) return "gone";
    const { room: _, game: __, atBoard: _____, turn, dart, why, age: ___, deletes: ____, ...seen } = info;
    const print = createHash("sha256").update(jpeg.data).digest("base64url");
    const taken = from - info.age;
    return this.keep(
      phone,
      info,
      { data: jpeg.data, kind: PICTURES, print, first: taken, taken },
      ({ id, evening, game, taken }) =>
        this.run(
          "INSERT INTO pictures VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          ...[id, evening, phone, game, turn, dart ?? null, why, taken],
          ...[jpeg.data.length, jpeg.width, jpeg.height, JSON.stringify(seen), print],
        ),
    );
  }

  async saveLog(phone: number, info: TrainingLog, log: CleanLog, from: number): Promise<Saved> {
    const { bytes } = this.all<{ bytes: number }>(
      `SELECT COALESCE(SUM(l.bytes), 0) AS bytes FROM evening_games g
         JOIN logs l ON l.evening = g.evening AND l.game = g.number WHERE g.game = ? AND l.phone = ?`,
      info.game,
      phone,
    )[0]!;
    if (bytes >= LOG_PER_GAME_BYTES) return "enough";
    const data = await zipped(log.text);
    const print = sha256(log.text).toString("base64url");
    const taken = from - info.age;
    // By the phone's own clock: how long before the part was made its first line is from.
    const first = taken - Math.max(0, info.at - log.from);
    return this.keep(phone, info, { data, kind: LOGS, print, first, taken }, ({ id, evening, game, taken }) =>
      this.run(
        "INSERT INTO logs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ...[id, evening, phone, game, taken, data.length, Buffer.byteLength(log.text), log.lines, log.leftOut],
        ...[log.from, taken - info.at, print],
      ),
    );
  }

  /**
   * Writes the file, and then what is about it with `insert`. `taken`: when it was made, and `first`: when it began. A
   * picture is one moment.
   */
  private async keep(
    phone: number,
    { game, deletes, ...where }: Pick<TrainingPicture, "room" | "game" | "deletes" | "atBoard">,
    { data, kind, print, ...span }: { data: Buffer; kind: Kind; print: string; first: number; taken: number },
    insert: (row: { id: string; evening: string; game: number; taken: number }) => void,
  ): Promise<Saved> {
    const info = { room: placeOf(where), game, deletes };
    const turnsNow = () => this.o.turnsOf(info.room, info.game);
    if (!turnsNow()) return "gone";
    const bytes = onDisk(data.length);
    if (this.used() + this.reserved + bytes > this.maxBytes) return "full";
    const id = randomBytes(16).toString("hex");
    const path = this.path(kind, id);
    const part = `${path}.part`;
    this.reserved += bytes;
    try {
      if (await this.diskIsFull()) return "disk-full";
      await writeFile(part, data, { flag: "wx" });
      await rename(part, path);
      // Two pictures of a camera, or two parts of a log, are never the same to the last byte: this one is sent again,
      // because the phone never heard that it arrived. Stored twice, it could be deleted once.
      const known = this.all("SELECT 1 FROM kept WHERE print = ?", print).length > 0;
      if (known || this.isDeleted(phone, info, span, print) || !this.isOn(phone)) {
        await rm(path, { force: true });
        return known ? "saved" : "deleted";
      }
      // Not from before the file was written: until something of the game is here, its changes aren't written down.
      const turns = turnsNow();
      if (!turns) {
        await rm(path, { force: true });
        return "gone";
      }
      this.transaction(() => this.insert(info, span.taken, turns, (row) => insert({ id, ...row })));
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

  private isDeleted(
    phone: number,
    info: Pick<TrainingPicture, "room" | "game" | "deletes">,
    { first, taken }: { first: number; taken: number },
    print: string,
  ): boolean {
    const { room, game, deletes } = info;
    if (deletes !== this.deletesOf(phone)) return true;
    if (this.all("SELECT 1 FROM deleted_prints WHERE print = ?", print).length > 0) return true;
    return (
      this.all(
        `SELECT 1 FROM deleted_evenings
         WHERE room = ? AND test = ? AND (phone IS NULL OR phone = ?)
           AND ? >= since AND ? <= until + ${DELETE_MARGIN_MS}`,
        ...[this.hidden(room), Number(this.isTest(game)), phone, taken, first],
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
    { room, game }: { room: string; game: string },
    at: number,
    turns: readonly Turn[],
    into: (row: { evening: string; game: number; taken: number }) => void,
  ) {
    // Whole seconds are enough, and say less.
    const taken = Math.floor(at / 1000) * 1000;
    const test = Number(this.isTest(game));
    const evening = this.eveningOf(room, taken, test);
    if (test) this.run("UPDATE test_rooms SET last = MAX(last, ?) WHERE room = ?", taken, this.hidden(room));
    into({ evening, game: this.gameNumber(evening, game, turns), taken });
    this.changed(evening);
  }

  /** The room's evening at that time, or a new one. A test evening is always one of its own. */
  private eveningOf(room: string, taken: number, test: number): string {
    const [evening] = this.all<{ id: string }>("SELECT id FROM evenings WHERE room = ? AND test = ?", room, test)
      .map(({ id }) => ({ id, ...this.spanOf(id) }))
      .filter(({ from, to }) => taken >= from - EVENING_GAP_MS && taken <= to + EVENING_GAP_MS)
      .sort((a, b) => b.to - a.to);
    if (evening) return evening.id;
    const id = randomBytes(6).toString("hex");
    this.run("INSERT INTO evenings (id, room, test, test_only) VALUES (?, ?, ?, ?)", id, room, test, test);
    return id;
  }

  /**
   * The first and the last of an evening. One evening at a time: in a query over several, SQLite can't use the indexes
   * below `kept`, and reads all there is.
   */
  private spanOf(evening: string): { from: number; to: number } {
    return this.all<{ from: number; to: number }>(
      'SELECT MIN(taken_at) AS "from", MAX(taken_at) AS "to" FROM kept WHERE evening = ?',
      evening,
    )[0]!;
  }

  /** Games are only numbered: 1 for the first of the evening that has a picture or a log. */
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
    // What was thrown before this. From here on every change is written down.
    this.updateVisits(evening, next, turns, { byPerson: false, followed: false });
    return next;
  }

  /** The score of a game changed. Does nothing for a game without pictures or logs. */
  scoreChanged({ game, turns, byPerson }: { game: string; turns: readonly Turn[]; byPerson: boolean }): void {
    try {
      // The room is forgotten together with its games.
      const at = this.all<{ evening: string; number: number; room: string }>(
        "SELECT g.evening, g.number, e.room FROM evening_games g JOIN evenings e ON e.id = g.evening WHERE g.game = ?",
        game,
      );
      if (at.length === 0) return;
      const followed = !this.missed.has(game);
      this.transaction(() => {
        for (const { evening, number, room } of at) {
          // An evening at one of two boards doesn't hear of the darts at the other one.
          const its = inPlace(room).board === undefined ? turns : this.o.turnsOf(room, game);
          if (its) this.updateVisits(evening, number, its, { byPerson, followed });
        }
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

  /** `phones`: those that are in the file. */
  setDownloaded(evening: string, version: number, phones: readonly number[]): void {
    this.transaction(() => {
      this.run("UPDATE evenings SET downloaded = ? WHERE id = ?", version, evening);
      for (const phone of phones)
        if (this.run("UPDATE phones SET downloaded = 1 WHERE id = ?", phone) > 0)
          this.run("INSERT OR IGNORE INTO copied VALUES (?, ?)", evening, phone);
    });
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
    return {
      id,
      from: info.from,
      testOnly: info.testOnly,
      testPhones: info.testPhones,
      phones: info.phones,
      pictures,
      logs: this.logsOf(info),
      visits,
    };
  }

  /** One log for each phone and game. */
  private logsOf({ id, from }: EveningInfo): StoredLog[] {
    const parts = this.all<{
      id: string;
      phone: number;
      game: number;
      lines: number;
      leftOut: number;
      behind: number;
    }>(
      `SELECT id, phone, game, lines, left_out AS leftOut, behind FROM logs WHERE evening = ?
       ORDER BY game, phone, clock, rowid`,
      id,
    );
    // The way here only makes a phone's clock seem further behind, so the least is nearest to what it was.
    const behind = new Map<number, number>();
    for (const p of parts) behind.set(p.phone, Math.min(p.behind, behind.get(p.phone) ?? Infinity));
    const logs = new Map<string, StoredLog>();
    for (const { id, phone, game, lines, leftOut } of parts) {
      const key = `${game} ${phone}`;
      const start = from - behind.get(phone)!;
      const log = logs.get(key) ?? { phone, game, parts: [], lines: 0, leftOut: 0, start };
      log.parts.push(id);
      log.lines += lines;
      log.leftOut += leftOut;
      logs.set(key, log);
    }
    return [...logs.values()];
  }

  /** How much a download of this evening, or of everything, is. */
  sizeOf(evening?: string): { files: number; bytes: number } {
    return this.all<{ files: number; bytes: number }>(
      `SELECT COUNT(*) AS files, COALESCE(SUM(bytes), 0) AS bytes FROM
         (SELECT evening, size AS bytes FROM pictures UNION ALL SELECT evening, bytes FROM logs)
       WHERE ?1 IS NULL OR evening = ?1`,
      evening ?? null,
    )[0]!;
  }

  /** The lines of a part of a log, or null when it was deleted in the meantime. */
  async logPart(id: string): Promise<Buffer | null> {
    if (this.all("SELECT 1 FROM logs WHERE id = ?", id).length === 0) return null;
    return readFile(this.path(LOGS, id))
      .then((data) => unzipped(data))
      .catch(() => null);
  }

  /** A picture's file, or null when there is no such picture. */
  async file(id: string): Promise<Buffer | null> {
    if (this.all("SELECT 1 FROM pictures WHERE id = ?", id).length === 0) return null;
    return readFile(this.path(PICTURES, id)).catch(() => null);
  }

  evenings(): EveningInfo[] {
    const rows = this.all<{
      id: string;
      version: number;
      removed: number;
      files: number;
      test_only: number;
      test: number;
      downloaded: EveningInfo["downloaded"];
      pictures: number;
      bytes: number;
    }>(
      `SELECT e.id, e.version, e.removed, (SELECT COUNT(*) FROM kept WHERE evening = e.id) AS files, e.test_only, e.test, CASE e.downloaded WHEN e.version THEN 'yes' WHEN -1 THEN 'no' ELSE 'changed' END AS downloaded,
         (SELECT COUNT(*) FROM pictures WHERE evening = e.id) AS pictures,
         (SELECT COALESCE(SUM(size), 0) FROM pictures WHERE evening = e.id) AS bytes
       FROM evenings e`,
    ).map((e) => ({ ...e, ...this.spanOf(e.id) }));
    rows.sort((a, b) => b.from - a.from);
    const tests = new Set(this.all<{ id: number }>(`SELECT id FROM phones WHERE ${ONLY_TESTS}`).map((p) => p.id));
    return rows.map(({ test_only, test, ...e }) => {
      const phones = this.phonesOf(e.id);
      const testPhones = phones.filter((id) => tests.has(id));
      return {
        ...e,
        phones,
        testPhones,
        logs: this.all<EveningInfo["logs"][number]>(
          "SELECT phone, SUM(bytes) AS bytes FROM logs WHERE evening = ? GROUP BY phone ORDER BY phone",
          e.id,
        ),
        takenBack: this.takenBack(e.id),
        testOnly: test_only === 1,
        test: test === 1,
        going: this.now() - e.to < EVENING_GAP_MS,
      };
    });
  }

  private phonesOf(evening: string): number[] {
    return this.all<{ phone: number }>("SELECT DISTINCT phone FROM kept WHERE evening = ? ORDER BY phone", evening).map(
      (p) => p.phone,
    );
  }

  goneEvenings(): GoneEvening[] {
    return this.all<{ id: string; copies: number; lost: number }>(
      "SELECT evening AS id, copies, 0 AS lost FROM gone UNION ALL SELECT evening, 0, 1 FROM lost",
    ).map(({ id, copies, lost }) => ({
      id,
      copies: copies === 1,
      lost: lost === 1,
      takenBack: this.takenBack(id),
    }));
  }

  private takenBack(evening: string): TakenBack[] {
    return this.all<TakenBack>("SELECT phone, times FROM taken_back WHERE evening = ? ORDER BY phone", evening);
  }

  phones(): PhoneInfo[] {
    type Row = Record<"on" | "link" | "allows" | "strict" | "testOnly", number> & { lastPicture: number | null };
    return this.all<Pick<PhoneInfo, "id" | "addedAt" | "pictures" | "lastLog"> & Row>(
      `SELECT f.id, f.added_at AS addedAt, f.key_hash IS NOT NULL AS "on",
         f.link, f.allows, f.strict, ${ONLY_TESTS} AS testOnly,
         (SELECT COUNT(*) FROM pictures WHERE phone = f.id) AS pictures,
         (SELECT MAX(taken_at) FROM pictures WHERE phone = f.id) AS lastPicture,
         (SELECT MAX(taken_at) FROM logs WHERE phone = f.id) AS lastLog
       FROM phones f ORDER BY f.id`,
    ).map(({ on, link, allows, strict, testOnly, lastPicture, ...p }) => ({
      ...{ ...p, on: on === 1, link: link === 1, allows: allows === 1, strict: strict === 1, testOnly: testOnly === 1 },
      last: lastPicture === null && p.lastLog === null ? null : Math.max(lastPicture ?? 0, p.lastLog ?? 0),
    }));
  }

  usage(): { used: number; max: number } {
    return { used: this.used(), max: this.maxBytes };
  }

  /** `fixed`: a real test evening. Its pictures in the training would make the test worth nothing. */
  setTestOnly(evening: string, testOnly: boolean): "done" | "gone" | "fixed" {
    const e = this.evenings().find(({ id }) => id === evening);
    if (!e) return "gone";
    if (e.test && !testOnly) return "fixed";
    this.run("UPDATE evenings SET test_only = ? WHERE id = ?", testOnly ? 1 : 0, evening);
    if (e.testOnly !== testOnly && e.testPhones.length < e.phones.length) this.changed(evening);
    return "done";
  }

  /** Whether something of this phone was in a whole download, ever: nobody here knows what became of that. */
  wasDownloaded(phone: number): boolean {
    return this.all("SELECT 1 FROM phones WHERE id = ? AND downloaded = 1", phone).length > 0;
  }

  /**
   * Deletes the pictures that fit all that is given, and the logs with them: with nothing given, everything. Returns how
   * many pictures.
   */
  async delete(which: { id?: string; evening?: string; phone?: number } = {}): Promise<number> {
    const parts = Object.entries(which).filter(([, v]) => v !== undefined);
    const where = parts.length ? `WHERE ${parts.map(([k]) => `${k} = ?`).join(" AND ")}` : "";
    const values = parts.map(([, v]) => v as SQLInputValue);
    // Not a number: nothing fits it, and for SQLite it would be the same as not given.
    if (Number.isNaN(which.phone)) return 0;
    // Whole evenings say nothing about a phone.
    const whose = which.id !== undefined ? 0 : which.phone;
    const [pictures, logs] = this.transaction(() => {
      this.rememberDelete(which);
      /** The evenings that have less now, or whose copies have to. */
      const from = new Set<string>();
      const files = SHELF.map((kind) => {
        const { table } = kind;
        this.run(
          `INSERT INTO deleted_prints SELECT DISTINCT print, ? FROM ${table} ${where ? `${where} AND` : "WHERE"} print IS NOT NULL
           ON CONFLICT DO UPDATE SET at = excluded.at`,
          ...[this.now(), ...values],
        );
        const found = this.all<{ id: string; evening: string; phone: number }>(
          `SELECT id, evening, phone FROM ${table} ${where}`,
          ...values,
        );
        this.run(`DELETE FROM ${table} ${where}`, ...values);
        for (const { evening, phone } of found) {
          this.run("UPDATE evenings SET removed = removed + 1 WHERE id = ?", evening);
          from.add(evening);
          // The last single one of a phone: then all of it was deleted.
          if (which.id !== undefined && !this.phonesOf(evening).includes(phone)) this.takeBack(evening, phone);
        }
        return found.map(({ id }) => this.path(kind, id));
      });
      if (which.phone !== undefined)
        for (const { evening } of this.all<{ evening: string }>(
          "SELECT evening FROM copied WHERE phone = ? AND (?2 IS NULL OR evening = ?2)",
          ...[which.phone, which.evening ?? null],
        ))
          from.add(evening);
      if (whose !== undefined) for (const evening of from) this.takeBack(evening, whose);
      // Unless a copy still has another phone: then that part is only gone here because the server lost it.
      this.run(
        `INSERT OR REPLACE INTO gone SELECT id, ?1, ?2 FROM evenings
         WHERE id NOT IN (SELECT evening FROM kept) AND (?2 = 0 OR id NOT IN (SELECT evening FROM copied))`,
        this.now(),
        Number(whose !== undefined),
      );
      this.dropEmptyEvenings();
      return files as [string[], string[]];
    });
    this.dropGonePhones();
    const files = [...pictures, ...logs];
    // One that can't be removed now goes at the next start, because it has no row any more.
    await Promise.all(files.map((file) => rm(file, { force: true }).catch(() => undefined)));
    if (files.length > 0) this.emptyLog();
    return pictures.length;
  }

  /** For the copies of an evening, also when nothing of it is here any more. 0 as the phone: a single picture. */
  private takeBack(evening: string, phone: number): void {
    this.run(
      "INSERT INTO taken_back VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET times = times + 1",
      ...[evening, phone],
    );
    this.run("DELETE FROM copied WHERE evening = ? AND phone = ?", evening, phone);
    // Whoever has a copy gets the full time again to hear of it.
    for (const table of ["gone", "lost"]) this.run(`UPDATE ${table} SET at = ? WHERE evening = ?`, this.now(), evening);
  }

  /** For what is still on its way, or waits on a phone. */
  private rememberDelete({ id, evening, phone }: { id?: string; evening?: string; phone?: number }): void {
    if (id !== undefined) return;
    if (evening === undefined) {
      this.run("UPDATE phones SET deletes = ?1 WHERE ?2 IS NULL OR id = ?2", this.nextNumber(), phone ?? null);
      return;
    }
    const [e] = this.all<{ room: string; test: number; since: number; until: number }>(
      `SELECT e.room, e.test, MIN(k.taken_at) - ${EVENING_GAP_MS} AS since, MAX(k.taken_at) + ${EVENING_GAP_MS} AS until
       FROM evenings e JOIN kept k ON k.evening = e.id WHERE e.id = ? AND e.room IS NOT NULL GROUP BY e.id`,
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
    this.run(
      `INSERT OR IGNORE INTO lost SELECT id, ? FROM evenings WHERE id NOT IN (SELECT evening FROM kept)
         AND id NOT IN (SELECT evening FROM gone) AND id IN (SELECT evening FROM copied)`,
      this.now(),
    );
    this.run("DELETE FROM evenings WHERE id NOT IN (SELECT evening FROM kept)");
  }

  /** One that is off is only remembered for as long as there is something of it, here or in a copy. */
  private dropGonePhones(): void {
    this.run(
      "DELETE FROM phones WHERE key_hash IS NULL AND id NOT IN (SELECT phone FROM kept UNION SELECT phone FROM copied)",
    );
  }
}
