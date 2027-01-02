import { NAMES_PHONE, type BoardPhone } from "@knurl/protocol/board-session";
import { OLD_TEXT, type Told, type TrainingPicture } from "@knurl/protocol/training";
import { LogLineSchema, type CleanLog, type TrainingLog } from "@knurl/protocol/training-log";
import type { Turn } from "@knurl/rules";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { readFile, rename, rm, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { BoardSessions, type SessionInfo } from "./board-sessions";
import type { StoredEvening, StoredLog, StoredPicture, Use } from "./export";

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
/** In how many parts of a log it can say what kind of phone it is: finding out takes a moment. */
const KIND_WITHIN = 2;
/** What a file takes on the disk, more or less: whole blocks. */
const BLOCK = 4096;
const DAY = 24 * HOUR;
/** What visitors sent is deleted after this. */
export const VISITORS_KEPT_MS = 365 * DAY;
/** The rooms in which a visitor's phone can be the camera in a day. */
const VISITED_PER_DAY = 5;
/** One evening has about 3 MB in all of its games. */
const VISITOR_LOG_PER_GAME_BYTES = 10_000_000;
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
  // Visitors: phones whose own user turned them on, without the code or a link. No table that an older version writes to by
  // position gets a column here, so that one still runs on it. It doesn't know visitors, so everything of them is also
  // marked as only for testing.
  // - `barred`: the owner turned this one off, so its user can't turn it on again.
  // - visitor_evenings: these never have anything of the owner's phones, see VISITORS. `looked`: the owner looked at it.
  // - visitor_parts: what a phone sent as a visitor, so that the year is only about that. `first`: from when its first file
  //   is. A year later it goes, also from copies, so a row stays for as long as there is a copy.
  // - visited: in which rooms a visitor was the camera, as a print.
  `ALTER TABLE phones ADD COLUMN visitor INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE phones ADD COLUMN barred INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE visitor_evenings (
    evening TEXT PRIMARY KEY,
    looked INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;
  CREATE TABLE visitor_parts (
    evening TEXT NOT NULL,
    phone INTEGER NOT NULL,
    first INTEGER NOT NULL,
    PRIMARY KEY (evening, phone)
  ) WITHOUT ROWID;
  CREATE TABLE visited (
    phone INTEGER NOT NULL REFERENCES phones(id) ON DELETE CASCADE,
    room TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (phone, room)
  ) WITHOUT ROWID;`,
  // What visitors sent can be for testing too, and then for the whole phone: its other evenings are of the same board.
  // - `tests`: nothing of this phone goes into a training. `strict` is then on too, for an older version.
  // - `trained_at`: when something of it was first downloaded for training. A model can know its board from then on.
  // - `testing`: this evening may be used for testing, as `looked` says it for training.
  // - `tries`: this link also has the new camera model in it.
  // The triggers also hold for an older version, that knows nothing of all this:
  // - a new picture has to be looked at, whatever it is used for;
  // - what is of a test phone is never ticked for training, also not when only a log of it comes in;
  // - with the code or a link such a phone becomes the owner's, and stays only for testing;
  // - a download of what is for training is remembered. What was downloaded before this gets the time of the update.
  `ALTER TABLE phones ADD COLUMN tests INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE phones ADD COLUMN trained_at INTEGER;
  ALTER TABLE visitor_evenings ADD COLUMN testing INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE links ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;
  CREATE TRIGGER new_picture AFTER INSERT ON pictures BEGIN
    UPDATE visitor_evenings SET looked = 0, testing = 0 WHERE evening = NEW.evening;
  END;
  CREATE TRIGGER new_test_log AFTER INSERT ON logs WHEN (SELECT tests FROM phones WHERE id = NEW.phone) = 1 BEGIN
    UPDATE visitor_evenings SET looked = 0 WHERE evening = NEW.evening;
  END;
  CREATE TRIGGER tests_not_ticked AFTER UPDATE OF looked ON visitor_evenings
  WHEN NEW.looked = 1 AND EXISTS (
    SELECT 1 FROM phones WHERE tests = 1 AND id IN (SELECT phone FROM kept WHERE evening = NEW.evening)
  ) BEGIN
    UPDATE visitor_evenings SET looked = 0 WHERE evening = NEW.evening;
  END;
  CREATE TRIGGER tests_strict AFTER UPDATE OF strict ON phones WHEN NEW.tests = 1 AND NEW.strict = 0 BEGIN
    UPDATE phones SET strict = 1 WHERE id = NEW.id;
  END;
  CREATE TRIGGER trained AFTER UPDATE OF downloaded ON evenings BEGIN
    UPDATE phones SET trained_at = unixepoch() * 1000
    WHERE trained_at IS NULL AND allows = 1 AND id IN (SELECT phone FROM kept WHERE evening = NEW.id) AND
      CASE (SELECT looked FROM visitor_evenings WHERE evening = NEW.id)
        WHEN 1 THEN NEW.test = 0 AND (strict = 0 OR visitor = 1)
        WHEN 0 THEN 0
        ELSE NEW.test_only = 0 AND strict = 0
      END;
  END;
  UPDATE evenings SET downloaded = downloaded WHERE downloaded >= 0;`,
  // Board sessions, see board-sessions.ts. Each is an evening of visitors with the same id, so that deleting, the year and
  // what it may be used for also work in an older version. All the rest goes with its evening or its picture.
  // - darts_links: `token` is the link itself, so that the owner can show it again. Gone once it is stopped.
  // - board_sessions: `before`: this board was sent before. `takes`: until when pictures can be made, and `until`: until when
  //   somebody can send them and point out the darts. `bytes`: all that ever came. `begun`: something did. `times`: how long
  //   each part took, and on what kind of phone.
  // - board_pictures: `place`: which one of the session. Null for a moment, when another one takes its place.
  `CREATE TABLE darts_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT UNIQUE,
    until INTEGER NOT NULL,
    most INTEGER NOT NULL,
    used INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE board_sessions (
    id TEXT PRIMARY KEY,
    phone INTEGER NOT NULL REFERENCES phones(id) ON DELETE CASCADE,
    link INTEGER NOT NULL REFERENCES darts_links(id) ON DELETE CASCADE,
    before INTEGER NOT NULL,
    began INTEGER NOT NULL,
    takes INTEGER NOT NULL,
    until INTEGER NOT NULL,
    bytes INTEGER NOT NULL DEFAULT 0,
    begun INTEGER NOT NULL DEFAULT 0,
    times TEXT
  ) WITHOUT ROWID;
  CREATE TABLE board_pictures (
    picture TEXT PRIMARY KEY REFERENCES pictures(id) ON DELETE CASCADE,
    session TEXT NOT NULL,
    place TEXT,
    UNIQUE (session, place)
  ) WITHOUT ROWID;
  CREATE TABLE board_marks (
    session TEXT NOT NULL REFERENCES evenings(id) ON DELETE CASCADE,
    turn INTEGER NOT NULL,
    marks TEXT NOT NULL,
    PRIMARY KEY (session, turn)
  ) WITHOUT ROWID;`,
  // Which text somebody said yes to, and the AI services that it named: see Told. Without one it's the old text, and that said
  // nothing about AI. Older versions know nothing of it, so what comes in while one runs is also of the old text.
  // - phones: of the yes to saving in games. Null: none since it was let in, as with a yes to only a board session.
  // - told: of a picture or a part of a log, as the yes was when it was made. So a later yes never counts for earlier ones.
  // The first trigger also holds for an older version: a phone that is let in there said yes to the text of that one.
  `ALTER TABLE phones ADD COLUMN yes_text INTEGER;
  ALTER TABLE phones ADD COLUMN yes_ai TEXT;
  UPDATE phones SET yes_text = 1;
  ALTER TABLE board_sessions ADD COLUMN yes_text INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE board_sessions ADD COLUMN yes_ai TEXT;
  CREATE TABLE told (id TEXT PRIMARY KEY, yes_text INTEGER NOT NULL, yes_ai TEXT) WITHOUT ROWID;
  CREATE TRIGGER let_in AFTER UPDATE OF key_hash ON phones WHEN NEW.key_hash IS NOT NULL BEGIN
    UPDATE phones SET yes_text = NULL, yes_ai = NULL WHERE id = NEW.id;
  END;
  CREATE TRIGGER told_picture AFTER DELETE ON pictures BEGIN DELETE FROM told WHERE id = OLD.id; END;
  CREATE TRIGGER told_log AFTER DELETE ON logs BEGIN DELETE FROM told WHERE id = OLD.id; END;`,
];
/**
 * In front of the room of a visitors' evening. An older version looks for a room's evening without knowing of visitors, and
 * doesn't find it like this. Otherwise it would put pictures of the owner's phones in there.
 */
const VISITORS = "visitors ";
const roomOf = (saved: string) => (saved.startsWith(VISITORS) ? saved.slice(VISITORS.length) : saved);
/** Of one evening. */
const FILES_OF =
  "SELECT id, evening, phone FROM pictures WHERE evening = ?1 UNION ALL SELECT id, evening, phone FROM logs WHERE evening = ?1";
/** Somebody else than the owner said yes to it. */
const BY_OTHERS =
  "(f.evening IN (SELECT evening FROM visitor_evenings) OR f.phone IN (SELECT id FROM phones WHERE link = 1))";
/** What of a phone is never trained on. */
const ONLY_TESTS = "(strict = 1 OR allows = 0)";
/** One of the owner's phones that is for testing already. What he chooses for an evening never changes those. */
const OWN_TESTS = `(visitor = 0 AND ${ONLY_TESTS})`;
/** The same in an evening of visitors that the owner looked at: there a visitor's own mark counts no more. */
const ONLY_TESTS_LOOKED = "((strict = 1 AND visitor = 0) OR allows = 0)";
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

/** What visitors may send in a day: one phone, one address, and all of them together. */
export type VisitorBytes = Record<"phone" | "address" | "all", number>;

export interface TrainingOptions {
  /** A folder of its own, on a disk that survives an update of the server. */
  dir: string;
  /** Without one, nobody gets in. */
  code: string | undefined;
  maxBytes: number;
  /**
   * Visitors may send too, and get this much room of their own. Without it, what there is of them only gets less. `asks`:
   * the camera page asks everybody, unless this is false. Board sessions come in with a link.
   */
  visitors?: { maxBytes: number; perDay?: VisitorBytes; asks?: boolean } | undefined;
  /** The AI services that the owner lets look at pictures and logs. Every text before a yes names them. */
  ai?: string | undefined;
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

export const asksVisitors = ({ visitors }: Pick<TrainingOptions, "visitors">): boolean =>
  visitors !== undefined && visitors.asks !== false;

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
  /** Of visitors' phones, and then only of those. */
  visitors?: true;
  /** Only for one of visitors. Unless it's "training", `testOnly` is true. */
  use?: Use;
  going: boolean;
  /** Only for a board session. */
  session?: SessionInfo;
  /**
   * Only when somebody else than the owner said yes to something of it. `ai`: the AI services that were named before the
   * yes, `all`: for all of that, and `own`: there is something from a phone of the owner's too, for which he decides.
   */
  told?: { ai: string[]; all: boolean; own: boolean };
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
  /** Its own user turned it on, without the code or a link. */
  visitor?: true;
  /** The owner chose testing for an evening of it, as a visitor's: that counts for the whole phone. */
  tests?: true;
  /** To which text its user said yes, when that is about games. Absent when the owner turned it on with the code. */
  yes?: Told;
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
  private readonly reserved = { own: 0, visitors: 0 };
  /** When it was last looked at. */
  private diskWasFull = false;
  /** What all files take, as long as it's known. Adding them up takes longer with each one, and games wait for it. */
  private total: { own: number; visitors: number } | null = null;
  /** What kind of phone the parts of logs say that it is, as far as somebody asked. */
  private readonly kinds = new Map<string, BoardPhone | "none">();
  /** People who send pictures of their own board. */
  readonly sessions: BoardSessions;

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
    this.sessions = new BoardSessions({
      now: this.now,
      run: (...a) => this.run(...a),
      all: (...a) => this.all(...a),
      transaction: (work) => this.transaction(work),
      phoneOf: (key) => this.phoneOf(key) ?? this.phoneOf(key, "off"),
      letIn: (key) => this.letInVisitor(key),
      room: () => ({ most: this.maxFor(true), free: this.maxFor(true) - this.used(true) }),
      deletesOf: (phone) => this.deletesOf(phone),
      shelve: (picture, ...a) => this.shelve({ ...picture, kind: PICTURES, visitor: true }, ...a),
      changed: (evening) => this.changed(evening),
      delete: (which) => this.delete(which),
    });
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
      // Not the visitors: those never had anything to do with the code.
      this.run("UPDATE phones SET off_key = key_hash, key_hash = NULL WHERE key_hash IS NOT NULL AND visitor = 0");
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
    this.sessions.forgetOld();
    this.run("DELETE FROM visited WHERE at < ?", this.now() - LINKED_MS);
    this.run("DELETE FROM visitor_evenings WHERE evening NOT IN (SELECT id FROM evenings)");
    this.run(
      `DELETE FROM visitor_parts WHERE evening NOT IN (SELECT evening FROM copied WHERE phone = visitor_parts.phone)
         AND evening NOT IN (SELECT evening FROM kept WHERE phone = visitor_parts.phone)`,
    );
    // Also one that the owner turned off, and one that is on and never sent anything, or not any more.
    this.run(
      `DELETE FROM phones WHERE visitor = 1 AND added_at < ? AND id NOT IN
         (SELECT phone FROM kept UNION SELECT phone FROM copied UNION SELECT phone FROM visited)`,
      this.now() - VISITORS_KEPT_MS,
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

  /**
   * What visitors sent goes after a year, and the same way as when they delete it: so it also goes from copies, and from
   * those of an evening that isn't here any more. Also what an older version put in an evening of the owner's. Never what
   * one of the owner's phones sent, wherever that is.
   */
  async deleteOldOfVisitors(): Promise<void> {
    // For the question on the camera page: nothing else may have looked at the disk for a while.
    await this.diskIsFull();
    const old = this.all<{ evening: string; phone: number }>(
      `SELECT evening, phone FROM visitor_parts WHERE first <= ?1
       UNION
       SELECT evening, phone FROM kept WHERE phone IN (SELECT id FROM phones WHERE visitor = 1)
         GROUP BY evening, phone HAVING MIN(taken_at) <= ?1`,
      this.now() - VISITORS_KEPT_MS,
    );
    for (const which of old) {
      await this.delete(which);
      this.run("DELETE FROM visitor_parts WHERE evening = ? AND phone = ?", which.evening, which.phone);
    }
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
      this.isNoVisitor(phone.id);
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

  /** With the code or a link it isn't a visitor's phone any more. What it sent as one stays with the visitors'. */
  private isNoVisitor(phone: number): void {
    this.run("UPDATE phones SET visitor = 0, barred = 0, strict = 0 WHERE id = ? AND visitor = 1", phone);
  }

  /**
   * Lets a visitor's phone in, which is the camera in this room now. It chose `key` itself, so when the answer got lost it
   * asks again and is the same phone. It asks for each room, and only of those it may send something. "no": the owner turned
   * it off, or it isn't a visitor's. "enough": too many rooms in a day.
   */
  addVisitor(
    key: string,
    room: string,
    told: Told = OLD_TEXT,
  ): { id: number; deletes: number; isNew: boolean } | "no" | "enough" {
    return this.transaction(() => {
      const id = this.phoneOf(key) ?? this.phoneOf(key, "off");
      if (id !== null) {
        const [known] = this.all("SELECT 1 FROM phones WHERE id = ? AND visitor = 1 AND barred = 0", id);
        if (!known) return "no";
        const others = "SELECT 1 FROM visited WHERE phone = ? AND room <> ? AND at > ?";
        if (this.all(others, id, this.hidden(room), this.now() - DAY).length >= VISITED_PER_DAY) return "enough";
      }
      // One that is on keeps its number: what waits on it was made with that.
      const phone = id !== null && this.isOn(id) ? { id, deletes: this.deletesOf(id) } : this.letIn(key);
      this.run("UPDATE phones SET visitor = 1, strict = 1 WHERE id = ?", phone.id);
      this.saidYes(phone.id, told);
      this.run("INSERT OR REPLACE INTO visited VALUES (?, ?, ?)", phone.id, this.hidden(room), this.now());
      return { ...phone, isNew: id === null };
    });
  }

  /**
   * To which text. Only the first time since the phone was let in: after that it can be a repeated request, or a page that
   * still shows another text. Then it's the old one, unless it's the same.
   */
  private saidYes(phone: number, { text, ai }: Told): void {
    const isNew = "UPDATE phones SET yes_text = ?, yes_ai = ? WHERE id = ? AND yes_text IS NULL";
    if (this.run(isNew, text, ai, phone) > 0) return;
    this.run(
      "UPDATE phones SET yes_text = ?, yes_ai = ? WHERE id = ? AND (yes_text <> ? OR yes_ai IS NOT ?)",
      ...[OLD_TEXT.text, OLD_TEXT.ai, phone, text, ai],
    );
  }

  /**
   * The phone of somebody with a link for a board session. One that is on stays as it is. A yes to a session is no yes to
   * anything else: one of the owner's that is off doesn't come on again by it. "no": that one, or one that he turned off.
   */
  private letInVisitor(key: string): { id: number; deletes: number } | "no" {
    const id = this.phoneOf(key) ?? this.phoneOf(key, "off");
    // It keeps its number: what waits on it was made with that.
    if (id !== null && this.isOn(id)) return { id, deletes: this.deletesOf(id) };
    if (id !== null && this.all("SELECT 1 FROM phones WHERE id = ? AND visitor = 1 AND barred = 0", id).length === 0)
      return "no";
    const phone = this.letIn(key);
    this.run("UPDATE phones SET visitor = 1, strict = 1 WHERE id = ?", phone.id);
    return phone;
  }

  isVisitor(phone: number): boolean {
    return this.all("SELECT 1 FROM phones WHERE id = ? AND visitor = 1", phone).length > 0;
  }

  /** What a phone gets back that has lost its key, and shows it from its cookie. */
  known(key: string): {
    id: number;
    on: boolean;
    link: boolean;
    visitor: boolean;
    barred: boolean;
    deletes: number;
  } | null {
    const id = this.phoneOf(key) ?? this.phoneOf(key, "off");
    if (id === null) return null;
    type Row = Record<"link" | "visitor" | "barred" | "deletes", number>;
    const [p] = this.all<Row>("SELECT link, visitor, barred, deletes FROM phones WHERE id = ?", id);
    const { link, visitor, barred, deletes } = p!;
    return { id, on: this.isOn(id), link: link === 1, visitor: visitor === 1, barred: barred === 1, deletes };
  }

  /** For one other phone, in the place of a link that waits. Only its print is kept, so it can be seen once. */
  makeLink(tries = false): { token: string; until: number; replaced: boolean } {
    const token = randomBytes(32).toString("base64url");
    const until = this.now() + LINK_WORKS_MS;
    return this.transaction(() => {
      const replaced = this.cancelLink();
      const hash = sha256(token).toString("hex");
      this.run("INSERT INTO links (hash, until, tries) VALUES (?, ?, ?)", hash, until, Number(tries));
      return { token, until, replaced };
    });
  }

  /** The link that waits to be used. `tries`: with the new camera model in it. */
  link(): { until: number; tries: boolean } | null {
    const [link] = this.all<{ until: number; tries: number }>(
      "SELECT until, tries FROM links WHERE phone IS NULL AND until > ?",
      this.now(),
    );
    return link ? { until: link.until, tries: link.tries === 1 } : null;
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
  addPhoneByLink(
    token: string,
    key: string,
    allows: boolean,
    told: Told = OLD_TEXT,
  ): { id: number; deletes: number } | null {
    const [hash, print] = [sha256(token).toString("hex"), sha256(key).toString("hex")];
    return this.transaction(() => {
      this.dropOldLinks();
      if (this.linkWorks(token)) {
        const phone = this.letIn(key);
        this.isNoVisitor(phone.id);
        // The link's user decides from now on, also about what this phone sent before.
        this.mark(phone.id, "UPDATE phones SET link = 1, allows = ? WHERE id = ?", allows);
        this.saidYes(phone.id, told);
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
      if (again) this.saidYes(again.id, told);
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
    // What visitors send is chosen for each evening.
    return this.transaction(() => {
      if (!this.isVisitor(phone)) {
        if (!testOnly) this.setTests(phone, false);
        if (this.all("SELECT 1 FROM phones WHERE id = ? AND strict <> ?", phone, Number(testOnly)).length > 0)
          this.chooseAgain(phone);
      }
      return this.mark(phone, "UPDATE phones SET strict = ? WHERE id = ? AND visitor = 0", testOnly);
    });
  }

  /** Whether this phone is for testing. When that changes, somebody has to choose again for its visitors' evenings. */
  private setTests(phone: number, on: boolean): void {
    if (this.all("SELECT 1 FROM phones WHERE id = ? AND tests = ?", phone, Number(on)).length > 0) return;
    this.chooseAgain(phone);
    // For a visitor `strict` is always on.
    this.mark(phone, `UPDATE phones SET tests = ?, strict = ${on ? 1 : "visitor"} WHERE id = ?`, on);
  }

  private chooseAgain(phone: number): void {
    const chosen = this.all<{ evening: string }>(
      `SELECT evening FROM visitor_evenings WHERE (looked = 1 OR testing = 1)
         AND evening IN (SELECT evening FROM kept WHERE phone = ?)`,
      phone,
    );
    for (const { evening } of chosen) {
      this.run("UPDATE visitor_evenings SET looked = 0, testing = 0 WHERE evening = ?", evening);
      this.changed(evening);
    }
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

  /**
   * It can't send anything any more. Its pictures stay, and its key is only good to ask about them and delete them.
   * `byOwner`: then a visitor can't turn it on again either.
   */
  removePhone(id: number, byOwner = false): boolean {
    if (byOwner) this.run("UPDATE phones SET barred = 1 WHERE id = ? AND visitor = 1", id);
    const removed =
      this.run("UPDATE phones SET off_key = key_hash, key_hash = NULL WHERE id = ? AND key_hash IS NOT NULL", id) > 0;
    this.dropGonePhones();
    return removed;
  }

  /** `visitors`: what those have. The rest is the owner's, with the database. */
  private used(visitors = false): number {
    const bytes = this.bytes()[visitors ? "visitors" : "own"];
    if (visitors) return bytes;
    const { page_count } = this.db.prepare("PRAGMA page_count").get() as { page_count: number };
    const { page_size } = this.db.prepare("PRAGMA page_size").get() as { page_size: number };
    return bytes + page_count * page_size;
  }

  private bytes(): { own: number; visitors: number } {
    if (this.total) return this.total;
    const sum = (are: string) =>
      this.all<{ bytes: number }>(
        `SELECT COALESCE(SUM((size + ${BLOCK - 1}) / ${BLOCK} * ${BLOCK}), 0) AS bytes FROM kept
           WHERE evening ${are} (SELECT evening FROM visitor_evenings)`,
      )[0]!.bytes;
    return (this.total = { own: sum("NOT IN"), visitors: sum("IN") });
  }

  private async diskIsFull(): Promise<boolean> {
    const { free, neededFree } = await this.disk();
    return (this.diskWasFull = free < neededFree);
  }

  /** The disk all this is on, and how much must stay free on it. */
  async disk(): Promise<DiskSpace & { neededFree: number }> {
    const { free, total } = await this.diskSpace(this.o.dir);
    return { free, total, neededFree: this.o.minFreeBytes ?? Math.max(MIN_FREE_BYTES, total * MIN_FREE_PART) };
  }

  /** Whether there is room for more, of the owner's phones or of visitors. */
  async storage(visitors = false): Promise<Storage> {
    if (this.isFull(visitors)) return "full";
    return (await this.diskIsFull()) ? "disk-full" : "ok";
  }

  private isFull(visitors: boolean): boolean {
    // Room for one large picture: otherwise it would say "ok" and refuse the next one.
    return this.used(visitors) + 500_000 > this.maxFor(visitors);
  }

  private maxFor(visitors: boolean): number {
    return visitors ? (this.o.visitors?.maxBytes ?? 0) : this.maxBytes;
  }

  /** Whether the camera page can ask a visitor, as far as it is known without looking at the disk. */
  hasRoomForVisitors(): boolean {
    return !this.diskWasFull && !this.isFull(true);
  }

  async save(
    phone: number,
    info: TrainingPicture,
    jpeg: { data: Buffer; width: number; height: number },
    /** When the phone started sending it. */
    from: number,
    /** What the yes was to when it was made, as the phone says. */
    told: Told = OLD_TEXT,
  ): Promise<Saved> {
    if (this.o.isComputers?.(info.game, info.turn)) return "gone";
    if (this.o.isElsewhere?.(info.game, info.turn, info.atBoard)) return "gone";
    const { room: _, game: __, atBoard: _____, turn, dart, why, age: ___, deletes: ____, ...seen } = info;
    const print = createHash("sha256").update(jpeg.data).digest("base64url");
    const taken = from - info.age;
    return this.keep(
      phone,
      info,
      { data: jpeg.data, kind: PICTURES, print, first: taken, taken, told },
      ({ id, evening, game, taken }) =>
        this.run(
          "INSERT INTO pictures VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          ...[id, evening, phone, game, turn, dart ?? null, why, taken],
          ...[jpeg.data.length, jpeg.width, jpeg.height, JSON.stringify(seen), print],
        ),
    );
  }

  /**
   * Whether its log may say what kind of phone it is: one that the owner turned on with the code, or after a yes to a text that
   * names that. `told`: what the phone says that its yes was to. That has to be the same as what is known here.
   */
  mayNamePhone(phone: number, told: Told): boolean {
    return (
      this.all(
        `SELECT 1 FROM phones WHERE id = ?
           AND ((link = 0 AND visitor = 0) OR (yes_text >= ? AND yes_text = ? AND yes_ai IS ?))`,
        ...[phone, NAMES_PHONE, told.text, told.ai],
      ).length > 0
    );
  }

  async saveLog(phone: number, info: TrainingLog, log: CleanLog, from: number, told: Told = OLD_TEXT): Promise<Saved> {
    const { bytes } = this.all<{ bytes: number }>(
      `SELECT COALESCE(SUM(l.bytes), 0) AS bytes FROM evening_games g
         JOIN logs l ON l.evening = g.evening AND l.game = g.number WHERE g.game = ? AND l.phone = ?`,
      info.game,
      phone,
    )[0]!;
    if (bytes >= (this.isVisitor(phone) ? VISITOR_LOG_PER_GAME_BYTES : LOG_PER_GAME_BYTES)) return "enough";
    const data = await zipped(log.text);
    const print = sha256(log.text).toString("base64url");
    const taken = from - info.age;
    // By the phone's own clock: how long before the part was made its first line is from.
    const first = taken - Math.max(0, info.at - log.from);
    return this.keep(phone, info, { data, kind: LOGS, print, first, taken, told }, ({ id, evening, game, taken }) =>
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
    {
      data,
      kind,
      print,
      told,
      ...span
    }: { data: Buffer; kind: Kind; print: string; told: Told; first: number; taken: number },
    insert: (row: { id: string; evening: string; game: number; taken: number }) => void,
  ): Promise<Saved> {
    const info = { room: placeOf(where), game, deletes };
    const turnsNow = () => this.o.turnsOf(info.room, info.game);
    if (!turnsNow()) return "gone";
    const visitor = this.isVisitor(phone);
    if (visitor && !this.wasIn(phone, where.room)) return "gone";
    let turns: readonly Turn[] | null = null;
    const refuses = () => {
      if (this.isDeleted(phone, info, span, print) || !this.isOn(phone)) return "deleted";
      // Not from before the file was written: until something of the game is here, its changes aren't written down.
      turns = turnsNow();
      return turns ? null : "gone";
    };
    return this.shelve({ data, kind, print, visitor }, refuses, (id) =>
      this.insert({ ...info, phone }, span.taken, turns!, (row) => {
        insert({ id, ...row });
        // Only when the phone's own yes says the same: what it sends can be from before that one.
        this.run(
          `INSERT INTO told SELECT ?, yes_text, yes_ai FROM phones
             WHERE id = ? AND yes_text > 1 AND yes_text = ? AND yes_ai IS ?`,
          ...[id, phone, told.text, told.ai],
        );
      }),
    );
  }

  /** Writes the file and then, unless `refuses` says by then why not, what is about it. */
  private async shelve(
    { data, kind, print, visitor }: { data: Buffer; kind: Kind; print: string; visitor: boolean },
    refuses: () => Saved | null,
    insert: (id: string) => void,
  ): Promise<Saved> {
    const whose = visitor ? "visitors" : "own";
    const bytes = onDisk(data.length);
    if (this.used(visitor) + this.reserved[whose] + bytes > this.maxFor(visitor)) return "full";
    const id = randomBytes(16).toString("hex");
    const path = this.path(kind, id);
    const part = `${path}.part`;
    this.reserved[whose] += bytes;
    try {
      if (await this.diskIsFull()) return "disk-full";
      await writeFile(part, data, { flag: "wx" });
      await rename(part, path);
      // Two pictures of a camera, or two parts of a log, are never the same to the last byte: this one is sent again,
      // because the phone never heard that it arrived. Stored twice, it could be deleted once.
      const no = this.all("SELECT 1 FROM kept WHERE print = ?", print).length > 0 ? "saved" : refuses();
      if (no) {
        await rm(path, { force: true });
        return no;
      }
      this.transaction(() => insert(id));
      if (this.total) this.total[whose] += bytes;
      return "saved";
    } catch (e) {
      await Promise.all([part, path].map((p) => rm(p, { force: true }).catch(() => undefined)));
      throw e;
    } finally {
      this.reserved[whose] -= bytes;
    }
  }

  /** Whether this visitor's phone was the camera in that room lately. For as long as it sends something, that counts on. */
  private wasIn(phone: number, room: string): boolean {
    const print = this.hidden(room);
    return this.run("UPDATE visited SET at = ? WHERE phone = ? AND room = ?", this.now(), phone, print) > 0;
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
         WHERE room = ? AND test = ? AND ((phone IS NULL AND ? = 0) OR phone = ?)
           AND ? >= since AND ? <= until + ${DELETE_MARGIN_MS}`,
        // Without a phone it was a whole evening of the owner's.
        ...[this.hidden(room), Number(this.isTest(game)), Number(this.isVisitor(phone)), phone, taken, first],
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
    { room, game, phone }: { room: string; game: string; phone: number },
    at: number,
    turns: readonly Turn[],
    into: (row: { evening: string; game: number; taken: number }) => void,
  ) {
    // Whole seconds are enough, and say less.
    const taken = Math.floor(at / 1000) * 1000;
    const test = Number(this.isTest(game));
    const evening = this.eveningOf(room, taken, test, this.isVisitor(phone) ? phone : null);
    if (test) this.run("UPDATE test_rooms SET last = MAX(last, ?) WHERE room = ?", taken, this.hidden(room));
    into({ evening, game: this.gameNumber(evening, game, turns), taken });
    this.changed(evening);
  }

  /** The room's evening at that time, or a new one. A test evening is always one of its own, and so is one of visitors. */
  private eveningOf(room: string, taken: number, test: number, visitor: number | null): string {
    const saved = visitor === null ? room : VISITORS + room;
    const [evening] = this.all<{ id: string }>("SELECT id FROM evenings WHERE room = ? AND test = ?", saved, test)
      .map(({ id }) => ({ id, ...this.spanOf(id) }))
      .filter(({ from, to }) => taken >= from - EVENING_GAP_MS && taken <= to + EVENING_GAP_MS)
      .sort((a, b) => b.to - a.to);
    const id = evening?.id ?? randomBytes(6).toString("hex");
    if (!evening) {
      const testOnly = visitor === null ? test : 1;
      this.run("INSERT INTO evenings (id, room, test, test_only) VALUES (?, ?, ?, ?)", id, saved, test, testOnly);
    }
    if (visitor !== null) {
      this.run("INSERT OR IGNORE INTO visitor_evenings (evening) VALUES (?)", id);
      this.run(
        `INSERT INTO visitor_parts VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET first = MIN(first, excluded.first)`,
        ...[id, visitor, taken],
      );
    }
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
        for (const { evening, number, room: saved } of at) {
          const room = roomOf(saved);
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
      const turns = this.o.turnsOf(roomOf(g.room), g.game);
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
    if (changes === 0) return;
    this.changed(evening);
    // The owner looked at pictures with another score. For testing that is no matter: a wrong score may be in there.
    this.run("UPDATE visitor_evenings SET looked = 0 WHERE evening = ?", evening);
  }

  private changed(evening: string): void {
    this.run("UPDATE evenings SET version = version + 1 WHERE id = ?", evening);
  }

  /**
   * A download begins, and what is for training in it can end up in a model. Before it goes out: while it does, somebody
   * can choose something else.
   */
  startDownload(evening: string): void {
    const e = this.info(evening);
    if (!e || e.testOnly) return;
    for (const phone of e.phones.filter((p) => !e.testPhones.includes(p)))
      this.run("UPDATE phones SET trained_at = ? WHERE id = ? AND trained_at IS NULL", this.now(), phone);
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
    const info = this.info(id);
    if (!info) return null;
    const pictures = this.all<Omit<StoredPicture, "board"> & { seen: string }>(
      `SELECT id, phone, game, turn, dart, why, taken_at AS takenAt, width, height, seen FROM pictures
       WHERE evening = ? ORDER BY taken_at, rowid`,
      id,
    ).map(({ seen, ...p }) => ({ ...p, ...(JSON.parse(seen) as Pick<StoredPicture, "board">) }));
    const session = info.session && { ...info.session, ...this.sessions.details(id) };
    const told = info.told && { told: this.toldOf(id) };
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
      to: info.to,
      ...(info.use && { visitors: { use: info.use, test: info.test, ...this.boundTo(info.phones) } }),
      testOnly: info.testOnly,
      testPhones: info.testPhones,
      phones: info.phones,
      pictures,
      logs: this.logsOf(info),
      visits,
      ...(session && { session }),
      ...told,
    };
  }

  /** Of each picture and part of a log in it. Not of what a phone sent that the owner turned on with the code. */
  private toldOf(evening: string): Map<string, Told> {
    return new Map(
      this.all<{ id: string } & Told>(
        `SELECT f.id, COALESCE(t.yes_text, ${OLD_TEXT.text}) AS text, t.yes_ai AS ai
           FROM (${FILES_OF}) f LEFT JOIN told t ON t.id = f.id WHERE ${BY_OTHERS}`,
        evening,
      ).map(({ id, ...told }) => [id, told]),
    );
  }

  private toldIn(evening: string): EveningInfo["told"] {
    const all = this.all<{ ai: string | null; others: number }>(
      `SELECT DISTINCT t.yes_ai AS ai, ${BY_OTHERS} AS others FROM (${FILES_OF}) f LEFT JOIN told t ON t.id = f.id`,
      evening,
    );
    const others = all.filter((f) => f.others === 1);
    if (others.length === 0) return undefined;
    const ai = others.flatMap((f) => f.ai ?? []).sort();
    return { ai, all: ai.length === others.length, own: others.length < all.length };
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

  /** How much a download is: of this evening, or of everything from the owner's phones or from visitors. */
  sizeOf(evening?: string, visitors = false): { files: number; bytes: number } {
    return this.all<{ files: number; bytes: number }>(
      `SELECT COUNT(*) AS files, COALESCE(SUM(bytes), 0) AS bytes FROM
         (SELECT evening, size AS bytes FROM pictures UNION ALL SELECT evening, bytes FROM logs)
       WHERE evening = ?1 OR
         (?1 IS NULL AND evening ${visitors ? "IN" : "NOT IN"} (SELECT evening FROM visitor_evenings))`,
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

  /**
   * On what kind of phone the games of an evening were, for the phones that said so. Only their logs say it, near the start
   * of each one.
   */
  async phoneKinds(evening: EveningInfo): Promise<{ phone: number; kind: BoardPhone }[]> {
    const kinds = new Map<number, BoardPhone>();
    for (const { phone, parts } of evening.logs.length > 0 ? this.logsOf(evening) : [])
      for (const id of parts.slice(0, KIND_WITHIN)) {
        if (kinds.has(phone)) break;
        const kind = this.kinds.get(id) ?? (await this.readKind(id));
        // A part never changes. One that couldn't be read now is tried again.
        if (kind) this.kinds.set(id, kind);
        if (kind && kind !== "none") kinds.set(phone, kind);
      }
    return [...kinds].map(([phone, kind]) => ({ phone, kind })).sort((a, b) => a.phone - b.phone);
  }
  private async readKind(part: string): Promise<BoardPhone | "none" | null> {
    const text = (await this.logPart(part))?.toString();
    if (text === undefined) return null;
    const line = text.split("\n").find((l) => l.includes('"type":"device"'));
    const known = LogLineSchema.safeParse(line && JSON.parse(line));
    if (!known.success || known.data.type !== "device") return "none";
    const { t: _, type: __, ...kind } = known.data;
    return kind;
  }

  /** A picture's file, or null when there is no such picture. */
  async file(id: string): Promise<Buffer | null> {
    if (this.all("SELECT 1 FROM pictures WHERE id = ?", id).length === 0) return null;
    return readFile(this.path(PICTURES, id)).catch(() => null);
  }

  /** Those of the owner's phones, or those of visitors. */
  evenings(visitors = false): EveningInfo[] {
    return this.infos().filter((e) => (e.visitors === true) === visitors);
  }

  private info(id: string): EveningInfo | undefined {
    return this.infos().find((e) => e.id === id);
  }

  private infos(): EveningInfo[] {
    const rows = this.all<{
      id: string;
      version: number;
      removed: number;
      files: number;
      test_only: number;
      test: number;
      /** Null when it isn't one of visitors. */
      looked: number | null;
      testing: number | null;
      downloaded: EveningInfo["downloaded"];
      pictures: number;
      bytes: number;
    }>(
      `SELECT e.id, e.version, e.removed, (SELECT COUNT(*) FROM kept WHERE evening = e.id) AS files, e.test_only, e.test,
         (SELECT looked FROM visitor_evenings WHERE evening = e.id) AS looked,
         (SELECT testing FROM visitor_evenings WHERE evening = e.id) AS testing,
         CASE e.downloaded WHEN e.version THEN 'yes' WHEN -1 THEN 'no' ELSE 'changed' END AS downloaded,
         (SELECT COUNT(*) FROM pictures WHERE evening = e.id) AS pictures,
         (SELECT COALESCE(SUM(size), 0) FROM pictures WHERE evening = e.id) AS bytes
       FROM evenings e`,
    ).map((e) => ({ ...e, ...this.spanOf(e.id) }));
    rows.sort((a, b) => b.from - a.from);
    const phonesThat = (are: string) =>
      new Set(this.all<{ id: number }>(`SELECT id FROM phones WHERE ${are}`).map((p) => p.id));
    const [ownTests, lookedTests] = [phonesThat(ONLY_TESTS), phonesThat(ONLY_TESTS_LOOKED)];
    const forTests = phonesThat(`tests = 1 OR ${OWN_TESTS}`);
    const sessions = this.sessions.infos();
    const useOf = (looked: number, testing: number | null, test: number, phones: number[]): Use => {
      if (looked === 1 && test === 0) return "training";
      return testing === 1 && phones.every((id) => forTests.has(id)) ? "testing" : "not-yet";
    };
    return rows.map(({ test_only, test, looked, testing, ...e }) => {
      const phones = this.phonesOf(e.id);
      const use = looked === null ? null : useOf(looked, testing, test, phones);
      const tests = use === "training" ? lookedTests : ownTests;
      const testPhones = phones.filter((id) => tests.has(id));
      const told = this.toldIn(e.id);
      return {
        ...e,
        phones,
        testPhones,
        logs: this.all<EveningInfo["logs"][number]>(
          "SELECT phone, SUM(bytes) AS bytes FROM logs WHERE evening = ? GROUP BY phone ORDER BY phone",
          e.id,
        ),
        takenBack: this.takenBack(e.id),
        // For an older version it always says so in the database for one of visitors.
        testOnly: use === null ? test_only === 1 : use !== "training",
        test: test === 1,
        ...(use !== null && { visitors: true as const, use }),
        going: this.now() - e.to < EVENING_GAP_MS,
        ...(sessions.has(e.id) && { session: sessions.get(e.id)! }),
        ...(told && { told }),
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

  /** `only`: this one. */
  phones(only?: number): PhoneInfo[] {
    type Row = Record<"on" | "link" | "allows" | "strict" | "testOnly" | "visitor" | "tests", number> & {
      lastPicture: number | null;
      yesText: number | null;
      yesAi: string | null;
    };
    return this.all<Pick<PhoneInfo, "id" | "addedAt" | "pictures" | "lastLog"> & Row>(
      `SELECT f.id, f.added_at AS addedAt, f.key_hash IS NOT NULL AS "on",
         f.link, f.allows, f.strict, f.visitor, f.tests, f.yes_text AS yesText, f.yes_ai AS yesAi, ${ONLY_TESTS} AS testOnly,
         (SELECT COUNT(*) FROM pictures WHERE phone = f.id) AS pictures,
         (SELECT MAX(taken_at) FROM pictures WHERE phone = f.id) AS lastPicture,
         (SELECT MAX(taken_at) FROM logs WHERE phone = f.id) AS lastLog
       FROM phones f WHERE ?1 IS NULL OR f.id = ?1 ORDER BY f.id`,
      only ?? null,
    ).map(({ on, link, allows, strict, testOnly, visitor, tests, lastPicture, yesText, yesAi, ...p }) => ({
      ...{ ...p, on: on === 1, link: link === 1, allows: allows === 1, strict: strict === 1, testOnly: testOnly === 1 },
      ...(visitor === 1 && { visitor: true as const }),
      ...(tests === 1 && { tests: true as const }),
      ...(yesText !== null && link + visitor > 0 && { yes: { text: yesText, ai: yesAi } }),
      last: lastPicture === null && p.lastLog === null ? null : Math.max(lastPicture ?? 0, p.lastLog ?? 0),
    }));
  }

  usage(visitors = false): { used: number; max: number } {
    return { used: this.used(visitors), max: this.maxFor(visitors) };
  }

  /**
   * `fixed`: a real test evening. Its pictures in the training would make the test worth nothing. Or one of visitors: for
   * those the owner has to look first.
   */
  setTestOnly(evening: string, testOnly: boolean): "done" | "gone" | "fixed" {
    const e = this.info(evening);
    if (!e) return "gone";
    if ((e.test || e.visitors) && !testOnly) return "fixed";
    this.run("UPDATE evenings SET test_only = ? WHERE id = ?", testOnly ? 1 : 0, evening);
    if (e.testOnly !== testOnly && e.testPhones.length < e.phones.length) this.changed(evening);
    return "done";
  }

  /**
   * What the choice for an evening of visitors depends on: which of its phones are for testing, and which can't be. The
   * owner's own only change at the phone itself. `marked`: those that he keeps for testing. `open`: those that can be trained
   * on.
   */
  private boundTo(phones: readonly number[]): {
    tests: number[];
    trained: { phone: number; at: number }[];
    marked: number[];
    open: number[];
  } {
    type Row = Record<"phone" | "tests" | "marked" | "open", number> & { at: number | null };
    const known = this.all<Row>(
      `SELECT id AS phone, tests = 1 OR (visitor = 0 AND strict = 1) AS tests, visitor = 0 AND strict = 1 AS marked,
         visitor = 0 AND NOT ${ONLY_TESTS} AS open, trained_at AS at FROM phones ORDER BY id`,
    ).filter(({ phone }) => phones.includes(phone));
    const those = (are: "tests" | "marked" | "open") => known.filter((p) => p[are] === 1).map((p) => p.phone);
    return {
      ...{ tests: those("tests"), marked: those("marked"), open: those("open") },
      trained: known.flatMap(({ phone, at }) => (at === null ? [] : [{ phone, at }])),
    };
  }

  /**
   * The owner has looked at an evening of visitors, and says what is left of it may be used for. `version`: of what he
   * saw. Testing is for the whole of its phones: a model that knows a board from another evening can't be tested on it. So
   * it goes only as long as none was downloaded for training, and training only from there, or without a phone for testing.
   * "changed": something came in since, that he can't have seen. "fixed": it can't be used for that.
   */
  setUse(evening: string, use: Use, version?: number): "done" | "gone" | "changed" | "fixed" {
    const e = this.info(evening);
    if (!e?.use) return "gone";
    if (use !== "not-yet" && version !== e.version) return "changed";
    if (use === e.use) return "done";
    const { tests, trained, marked, open } = this.boundTo(e.phones);
    if (use === "testing" && trained.length + open.length > 0) return "fixed";
    if (use === "training" && (e.test || marked.length > 0 || (tests.length > 0 && e.use !== "testing")))
      return "fixed";
    this.transaction(() => {
      const visitors = e.phones.filter((phone) => this.isVisitor(phone));
      if (use !== "not-yet") for (const phone of visitors) this.setTests(phone, use === "testing");
      this.run(
        "UPDATE visitor_evenings SET looked = ?, testing = ? WHERE evening = ?",
        ...[Number(use === "training"), Number(use === "testing"), evening],
      );
      this.changed(evening);
    });
    return "done";
  }

  /** Whether something of this phone was in a whole download, ever: nobody here knows what became of that. */
  wasDownloaded(phone: number): boolean {
    return this.all("SELECT 1 FROM phones WHERE id = ? AND downloaded = 1", phone).length > 0;
  }

  /**
   * Deletes the pictures that fit all that is given, and the logs with them: with nothing given, everything from the
   * owner's phones, or from `visitors`. Returns how many pictures.
   */
  async delete(which: { id?: string; evening?: string; phone?: number } = {}, visitors = false): Promise<number> {
    const parts = Object.entries(which).filter(([, v]) => v !== undefined);
    const where = parts.length
      ? `WHERE ${parts.map(([k]) => `${k} = ?`).join(" AND ")}`
      : `WHERE evening ${visitors ? "IN" : "NOT IN"} (SELECT evening FROM visitor_evenings)`;
    const values = parts.map(([, v]) => v as SQLInputValue);
    // Not a number: nothing fits it, and for SQLite it would be the same as not given.
    if (Number.isNaN(which.phone)) return 0;
    // Whole evenings say nothing about a phone.
    const whose = which.id !== undefined ? 0 : which.phone;
    const [pictures, logs] = this.transaction(() => {
      this.rememberDelete(which, visitors);
      /** The evenings that have less now, or whose copies have to. */
      const from = new Set<string>();
      const files = SHELF.map((kind) => {
        const { table } = kind;
        this.run(
          `INSERT INTO deleted_prints SELECT DISTINCT print, ? FROM ${table} ${where} AND print IS NOT NULL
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
    if (files.length > 0) this.total = null;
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
  private rememberDelete(
    { id, evening, phone }: { id?: string; evening?: string; phone?: number },
    visitors: boolean,
  ): void {
    if (id !== undefined) return;
    if (evening === undefined) {
      this.run(
        "UPDATE phones SET deletes = ?1 WHERE id = ?2 OR (?2 IS NULL AND visitor = ?3)",
        ...[this.nextNumber(), phone ?? null, Number(visitors)],
      );
      return;
    }
    // In the same room there can be an evening of the owner's phones, that has nothing to do with it.
    if (phone === undefined && this.all("SELECT 1 FROM visitor_evenings WHERE evening = ?", evening).length > 0) {
      for (const each of this.phonesOf(evening)) this.rememberDelete({ evening, phone: each }, visitors);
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
    const about = [this.hidden(roomOf(e.room)), e.test, phone ?? null, e.since, Math.min(e.until, this.now())];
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
    this.sessions.forgetEmpty();
  }

  /**
   * One that is off is only remembered for as long as there is something of it, here or in a copy. Longer when the owner
   * turned a visitor's off, see forgetOldLinks: otherwise it would only have to ask again.
   */
  private dropGonePhones(): void {
    this.run(
      "DELETE FROM phones WHERE key_hash IS NULL AND barred = 0 AND id NOT IN (SELECT phone FROM kept UNION SELECT phone FROM copied)",
    );
  }
}
