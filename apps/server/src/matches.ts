import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Role } from "@knurl/protocol";
import type { MatchRooms } from "./hub";

/** Of one board. More devices than fit there, each coming back a few times. */
export const KEYS_PER_BOARD = 100;
/** How many rooms are remembered with or without their boards. */
const MAX_CACHED = 10_000;

/** Without the other home for so long, the first home's own room opens again. */
export const WAITS_MS = 12 * 60 * 60_000;

export type Board = 1 | 2;

/** The device that the first home let in at the other board, until somebody there says that it is theirs. It only throws. */
export interface Guest {
  id: string;
  role: Role;
}

export interface Match {
  room: string;
  /** The first home's own room. Nobody at the other board may ever hear this code. */
  home: string;
  /** Of both boards. The second one has none until somebody has joined. */
  names: [string, string | null];
  closedAt: number | null;
}

interface MatchRow {
  room: string;
  home: string;
  name_1: string;
  name_2: string | null;
  link: Uint8Array;
  joined_at: number | null;
  seen_at: number;
  at_home: number;
  closed_at: number | null;
}

/** 256 random bits, so nobody can guess one, and a hash without salt gives nothing away. */
const newSecret = () => randomBytes(32).toString("base64url");
const hashOf = (secret: string) => createHash("sha256").update(secret).digest();
/** To know a key again without having it. */
export const keyId = (key: string) => hashOf(key).toString("base64url");

/**
 * Every transaction here begins with a write. So with two servers, during an update, the second one waits for the first and
 * then sees what that one did. One that begins to read fails when the other one writes before it does.
 *
 * The rooms of matches between two homes, their boards, and who may be at which. Every device has a key of its own for one
 * board of one match, and the other home comes in with a link. Of both the database only has a hash: they are shown once.
 */
export class Matches implements MatchRooms {
  private readonly cached = new Map<string, ReturnType<MatchRooms["boards"]>>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly transaction: <T>(work: () => T) => T,
    private readonly now: () => number,
  ) {}

  /** Asked for every message in every room, so it is remembered. `boardOf` looks again: another server can have changed it. */
  boards(room: string): { board: number; name: string }[] | null {
    const known = this.cached.get(room);
    if (known !== undefined) return known;
    const match = this.row(room);
    const boards = match
      ? [
          { board: 1, name: match.name_1 },
          { board: 2, name: match.name_2 ?? "" },
        ]
      : null;
    if (this.cached.size >= MAX_CACHED) this.cached.clear();
    this.cached.set(room, boards);
    return boards;
  }

  /** Undefined when this isn't a key for this room, or the match is over. Compares all, so the time tells nothing. */
  boardOf(room: string, key: string): Board | undefined {
    this.cached.delete(room);
    const hash = hashOf(key);
    let board: Board | undefined;
    for (const k of this.db.prepare("SELECT hash, board FROM match_keys WHERE room = ?").all(room) as {
      hash: Uint8Array;
      board: Board;
    }[])
      if (timingSafeEqual(k.hash, hash)) board = k.board;
    if (board) this.db.prepare("UPDATE match_keys SET created_at = ? WHERE hash = ?").run(this.now(), hash);
    return board;
  }

  /**
   * Makes the room of a match for this home, with a key for its own board and a link for the other home. "taken": another
   * room has this code. Null when the home has an open match already, or is the room of a match itself.
   */
  create(home: string, room: string, name: string): { key: string; link: string } | "taken" | null {
    const t = this.now();
    const link = newSecret();
    return this.transaction(() => {
      const isNew = this.db
        .prepare("INSERT OR IGNORE INTO rooms (code, created_at, last_used_at) VALUES (?, ?, ?)")
        .run(room, t, t);
      if (isNew.changes === 0) return "taken";
      const made = this.db
        .prepare(
          `INSERT OR IGNORE INTO matches (room, home, name_1, link, created_at, seen_at)
           SELECT ?, code, ?, ?, ?, ? FROM rooms WHERE code = ? AND code NOT IN (SELECT room FROM matches)`,
        )
        .run(room, name, hashOf(link), t, t, home);
      if (made.changes === 0) {
        this.db.prepare("DELETE FROM rooms WHERE code = ?").run(room);
        return null;
      }
      this.cached.delete(room);
      return { key: this.newKey(room, 1)!, link };
    });
  }

  /** A new link in the place of the old one, as long as nobody has joined. `name`: of the first board. */
  newLink(room: string, name: string): string | null {
    const link = newSecret();
    const r = this.db
      .prepare("UPDATE matches SET link = ?, name_1 = ? WHERE room = ? AND joined_at IS NULL AND closed_at IS NULL")
      .run(hashOf(link), name, room);
    this.cached.delete(room);
    return r.changes === 1 ? link : null;
  }

  /** Whether this is the link of this match. Also when it is over: it stays the way to its games. */
  isLink(room: string, link: string): boolean {
    const match = this.row(room);
    return timingSafeEqual(match?.link ?? hashOf(""), hashOf(link)) && match !== undefined;
  }

  /**
   * The other home joins with the link, and names its board. Only the first time that gives a key: after that somebody at
   * a board has to say yes. "same-name": both boards would have the same name. Null when the link is wrong, or the match over.
   *
   * `leaves`: a match that this home made itself, with a key of it. When nobody has joined that one, it closes (`left`).
   * Both happen or neither: the link works once, so joining without hearing the key would shut this home out.
   */
  join(
    room: string,
    link: string,
    name: string,
    leaves?: { room: string; key: string },
  ): { key: string; left: boolean } | "joined" | "same-name" | null {
    const match = this.row(room);
    const isOpen = (m = this.row(room)) => m?.closed_at === null && this.isLink(room, link);
    if (!match || !isOpen(match)) return null;
    if (isSameName(match.name_1, name)) return "same-name";
    const t = this.now();
    return this.transaction(() => {
      // Another server can have let somebody in since, replaced the link, or closed it.
      const joins = this.db
        .prepare(
          `UPDATE matches SET name_2 = ?, joined_at = ?, seen_at = ?
           WHERE room = ? AND link = ? AND joined_at IS NULL AND closed_at IS NULL`,
        )
        .run(name, t, t, room, match.link);
      if (joins.changes === 0) return isOpen() ? "joined" : null;
      this.cached.delete(room);
      const left =
        leaves !== undefined &&
        this.boardOf(leaves.room, leaves.key) !== undefined &&
        this.row(leaves.room)!.joined_at === null &&
        this.closeNow(leaves.room);
      return { key: this.newKey(room, 2)!, left };
    });
  }

  /** A key for one more device at this board. Null when the match is over. */
  addKey(room: string, board: Board): string | null {
    return this.transaction(() => this.newKey(room, board));
  }

  /**
   * The first home lets a device in at the other board. Null when there is one already, or the match is over. It doesn't
   * count for how many keys fit, so it never makes one of the other home go.
   */
  letIn(room: string, role: string): { key: string; id: string } | null {
    const [key, id] = [newSecret(), newSecret().slice(0, 16)];
    const added = this.db
      .prepare(
        `INSERT OR IGNORE INTO match_keys (hash, room, board, created_at, guest, guest_role)
         SELECT ?, room, 2, ?, ?, ? FROM matches WHERE room = ? AND closed_at IS NULL`,
      )
      .run(hashOf(key), this.now(), id, role, room);
    return added.changes === 1 ? { key, id } : null;
  }

  guest(room: string): Guest | undefined {
    return this.db
      .prepare("SELECT guest AS id, guest_role AS role FROM match_keys WHERE room = ? AND guest IS NOT NULL")
      .get(room) as unknown as Guest | undefined;
  }

  /**
   * Whose device has this key now: one of its board, or the one that the first home let in. Undefined when it doesn't work
   * any more. Another server can have changed that. `key`: see keyId.
   */
  isWhose(key: string): "theirs" | "guest" | undefined {
    const row = this.db.prepare("SELECT guest FROM match_keys WHERE hash = ?").get(Buffer.from(key, "base64url")) as
      { guest: string | null } | undefined;
    return row && (row.guest === null ? "theirs" : "guest");
  }

  /** It came in as another kind of device than it asked as. */
  guestIs(room: string, role: string): void {
    this.db
      .prepare("UPDATE match_keys SET guest_role = ? WHERE room = ? AND guest IS NOT NULL AND guest_role <> ?")
      .run(role, room, role);
  }

  /** It is theirs: a device like the others from now on. False when somebody has answered already. */
  accept(room: string, id: string): boolean {
    const r = this.db
      .prepare("UPDATE match_keys SET guest = NULL, guest_role = NULL WHERE guest = ? AND room = ?")
      .run(id, room);
    return r.changes === 1;
  }

  /** Its key doesn't work any more. False when somebody has answered already. */
  takeOut(room: string, id: string): boolean {
    return this.db.prepare("DELETE FROM match_keys WHERE guest = ? AND room = ?").run(id, room).changes === 1;
  }

  /** The open match that this home has. */
  openAt(home: string): Match | null {
    const row = this.db.prepare("SELECT * FROM matches WHERE home = ? AND closed_at IS NULL").get(home) as
      MatchRow | undefined;
    return row ? toMatch(row) : null;
  }

  /**
   * The match in which the devices of this home are now, or null when it plays in its own room: it went home, or the other
   * home wasn't there for 12 hours. From then on it stays home until somebody goes to the match again. `isThere`: whether
   * the other home is connected now.
   */
  awayAt(home: string, isThere: (room: string) => boolean): string | null {
    const match = this.db
      .prepare("SELECT room FROM matches WHERE home = ? AND closed_at IS NULL AND at_home = 0")
      .get(home) as { room: string } | undefined;
    return match && !this.goesHome(match.room, () => isThere(match.room)) ? match.room : null;
  }

  /** Whether the first home goes home now, because it has waited in this room for 12 hours. */
  goesHome(room: string, isThere: () => boolean): boolean {
    const match = this.row(room);
    if (!match || match.at_home === 1) return false;
    if (this.now() - match.seen_at < WAITS_MS || isThere()) return false;
    this.goHome(room);
    return true;
  }

  /** Whether the first home plays in its own room meanwhile. */
  isAtHome(room: string): boolean {
    return this.row(room)?.at_home === 1;
  }

  goHome(room: string): void {
    this.db.prepare("UPDATE matches SET at_home = 1 WHERE room = ?").run(room);
  }

  /** The match that waits while this home plays in its own room. `name`: of the other board, or null until somebody joins. */
  waitingAt(home: string): { room: string; name: string | null } | null {
    const row = this.db
      .prepare("SELECT room, name_2 AS name FROM matches WHERE home = ? AND closed_at IS NULL AND at_home = 1")
      .get(home) as { room: string; name: string | null } | undefined;
    return row ?? null;
  }

  /** The first home's own room, also when the match is over. Only to tell the devices in it something. */
  homeOf(room: string): string | null {
    return this.row(room)?.home ?? null;
  }

  /** The first home goes to its open match again, and waits there for the other one. Null when it has none. */
  goThere(home: string): string | null {
    this.db
      .prepare("UPDATE matches SET at_home = 0, seen_at = ? WHERE home = ? AND closed_at IS NULL")
      .run(this.now(), home);
    return this.openAt(home)?.room ?? null;
  }

  /** Somebody of the other home is there, or just left. */
  seen(room: string): void {
    this.db.prepare("UPDATE matches SET seen_at = ? WHERE room = ?").run(this.now(), room);
  }

  isClosed(room: string): boolean {
    return (this.row(room)?.closed_at ?? null) !== null;
  }

  /** For good: no key works any more. Its games stay, and so does the link that leads to them. */
  close(room: string): boolean {
    return this.transaction(() => this.closeNow(room));
  }

  private closeNow(room: string): boolean {
    const r = this.db
      .prepare("UPDATE matches SET closed_at = ? WHERE room = ? AND closed_at IS NULL")
      .run(this.now(), room);
    this.db.prepare("DELETE FROM match_keys WHERE room = ?").run(room);
    return r.changes === 1;
  }

  private row(room: string): MatchRow | undefined {
    return this.db.prepare("SELECT * FROM matches WHERE room = ?").get(room) as MatchRow | undefined;
  }

  /**
   * The ones that weren't used for the longest time make way: a device that lost its key can ask for another one. When a
   * key was last used is in `created_at`.
   */
  private newKey(room: string, board: Board): string | null {
    const key = newSecret();
    const added = this.db
      .prepare(
        `INSERT INTO match_keys (hash, room, board, created_at)
         SELECT ?, room, ?, ? FROM matches WHERE room = ? AND closed_at IS NULL`,
      )
      .run(hashOf(key), board, this.now(), room);
    if (added.changes === 0) return null;
    this.db
      .prepare(
        `DELETE FROM match_keys WHERE rowid IN
         (SELECT rowid FROM match_keys WHERE room = ? AND board = ? AND guest IS NULL
          ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?)`,
      )
      .run(room, board, KEYS_PER_BOARD);
    return key;
  }
}

const isSameName = (a: string, b: string) => a.trim().toLocaleLowerCase("en") === b.trim().toLocaleLowerCase("en");

const toMatch = (row: MatchRow): Match => ({
  room: row.room,
  home: row.home,
  names: [row.name_1, row.name_2],
  closedAt: row.closed_at,
});
