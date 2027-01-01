import { turnOfPlace, type BoardMarks, type BoardPicture, type BoardTimes } from "@knurl/protocol/board-session";
import { createHash, randomBytes } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import type { Saved } from "./training-store";

const DAY = 24 * 3_600_000;
/** For taking pictures, */
const TAKES_MS = 2 * 3_600_000;
/** and after that for sending them and pointing out the darts. As long as the phone keeps what it hasn't sent. */
const MARKS_MS = 2 * DAY;
const SESSIONS_PER_DAY = 3;
/** 20 turns and the photos of a sharp camera are about 45 MB. Also what was replaced by a better one counts. */
const SESSION_BYTES = 80e6;

export interface DartsLink {
  token: string;
  until: number;
  /** How many sessions it is for, and how many began with it. */
  most: number;
  used: number;
}
/** How far the sessions of the link are, of which something was sent. `busy`: pictures can still be made. */
export type Progress = Record<"complete" | "unfinished" | "busy", number>;

/** What the owner sees of it in the list. */
export interface SessionInfo {
  /** Of the empty board, from where somebody stood. */
  photos: number;
  /** Turns of which there are pictures, those of which the darts were pointed out, and how many darts that were. */
  thrown: number;
  turns: number;
  darts: number;
  /** Whoever sent it says that this board was sent before, perhaps from another phone. */
  before: boolean;
}
export interface SessionDetails {
  /** Which picture is which. */
  places: Record<string, string>;
  marks: Omit<BoardMarks, "session">[];
  times: Omit<BoardTimes, "session"> | null;
}
/** What a phone hears of a session of its own. */
export interface OwnSession {
  id: string;
  began: number;
  /** Until when pictures can be made, and until when they can be sent and the darts pointed out. Null: it is over. */
  takes: number | null;
  until: number | null;
  places: string[];
  /** Of which the darts were pointed out. */
  turns: number[];
}

/** What it needs of the store that it is a part of. */
interface Shelf {
  now: () => number;
  run: (sql: string, ...values: SQLInputValue[]) => number;
  all: <T>(sql: string, ...values: SQLInputValue[]) => T[];
  transaction: <T>(work: () => T) => T;
  letIn: (key: string) => { id: number; deletes: number; isNew: boolean } | "no";
  deletesOf: (phone: number) => number;
  shelve: (
    picture: { data: Buffer; print: string },
    refuses: () => Saved | null,
    insert: (id: string) => void,
  ) => Promise<Saved>;
  changed: (evening: string) => void;
  delete: (which: { id?: string; evening?: string; phone?: number }) => Promise<number>;
}

interface Session {
  id: string;
  phone: number;
  began: number;
  takes: number;
  until: number;
  bytes: number;
  begun: number;
  /** Null once the owner stopped the link. */
  token: string | null;
}

/**
 * People who send pictures of their own board, without a room or a game. Only with a link of the owner, that works for a
 * number of sessions, and until he stops it. A session has a fixed place for each picture, and nothing else gets in. It is
 * an evening of visitors, whoever's phone it is, so the owner looks at it before anything is used.
 */
export class BoardSessions {
  constructor(private readonly o: Shelf) {}

  /** Null when there is one already. */
  makeLink(most: number, until: number): DartsLink | null {
    if (this.link()) return null;
    const token = randomBytes(24).toString("base64url");
    this.o.run("INSERT INTO darts_links (token, until, most) VALUES (?, ?, ?)", token, until, most);
    return { token, until, most, used: 0 };
  }

  /** The one that works, or that would if there were sessions left. */
  link(): DartsLink | null {
    return (
      this.o.all<DartsLink>(
        "SELECT token, until, most, used FROM darts_links WHERE token IS NOT NULL AND until > ?",
        this.o.now(),
      )[0] ?? null
    );
  }

  progress(): Progress {
    const now = this.o.now();
    const all = this.o.all<{ id: string; takes: number }>(
      `SELECT s.id, s.takes FROM board_sessions s JOIN darts_links l ON l.id = s.link
         WHERE l.token IS NOT NULL AND l.until > ? AND s.id IN (SELECT id FROM evenings)`,
      now,
    );
    const infos = this.infos();
    const out: Progress = { complete: 0, unfinished: 0, busy: 0 };
    for (const { id, takes } of all) {
      const { thrown, turns } = infos.get(id)!;
      out[thrown > 0 && turns >= thrown ? "complete" : now <= takes ? "busy" : "unfinished"]++;
    }
    return out;
  }

  /** At once: also what was begun with it sends nothing more. */
  stopLink(): boolean {
    return this.o.run("UPDATE darts_links SET token = NULL WHERE token IS NOT NULL") > 0;
  }

  /** Whether somebody can begin with it. */
  opens(token: string): boolean {
    const link = this.link();
    return link !== null && link.token === token && link.used < link.most;
  }

  /** `isNew`: this phone was never here. "enough": too many sessions in a day. */
  begin(
    token: string,
    key: string,
    { id, before }: { id: string; before: boolean },
  ):
    | { takes: number; until: number; phone: number; deletes: number; isNew: boolean }
    | "closed"
    | "no"
    | "enough"
    | "taken" {
    return this.o.transaction(() => {
      const again = this.find(id);
      if (!again && !this.opens(token)) return "closed";
      const phone = this.o.letIn(key);
      if (phone === "no") return "no";
      const { id: number, deletes, isNew } = phone;
      if (again && again.phone !== number) return "taken";
      if (again) return { takes: again.takes, until: again.until, phone: number, deletes, isNew };
      if (this.o.all("SELECT 1 FROM evenings WHERE id = ?", id).length > 0) return "taken";
      const now = this.o.now();
      const today = this.o.all("SELECT 1 FROM board_sessions WHERE phone = ? AND began > ?", number, now - DAY);
      if (today.length >= SESSIONS_PER_DAY) return "enough";
      const takes = now + TAKES_MS;
      const until = takes + MARKS_MS;
      this.o.run(
        `INSERT INTO board_sessions (id, phone, link, before, began, takes, until)
           SELECT ?, ?, id, ?, ?, ?, ? FROM darts_links WHERE token = ?`,
        ...[id, number, Number(before), now, takes, until, token],
      );
      this.o.run("UPDATE darts_links SET used = used + 1 WHERE token = ?", token);
      return { takes, until, phone: number, deletes, isNew };
    });
  }

  private find(id: string): Session | null {
    return (
      this.o.all<Session>(
        `SELECT s.id, s.phone, s.began, s.takes, s.until, s.bytes, s.begun, l.token
           FROM board_sessions s JOIN darts_links l ON l.id = s.link WHERE s.id = ?`,
        id,
      )[0] ?? null
    );
  }

  /** Why this phone can't send anything to it now, or null. */
  private refuses(id: string, phone: number): "gone" | "deleted" | null {
    const s = this.find(id);
    if (s?.phone !== phone || s.token === null || this.o.now() > s.until) return "gone";
    // Everything of it was deleted: nothing of it comes back.
    return s.begun && this.o.all("SELECT 1 FROM evenings WHERE id = ?", id).length === 0 ? "deleted" : null;
  }

  /** Of this phone: what can go on, and what there is to delete. The newest first. */
  of(phone: number): OwnSession[] {
    const ids = this.o.all<{ id: string }>("SELECT id FROM board_sessions WHERE phone = ? ORDER BY began DESC", phone);
    return ids.flatMap(({ id }) => {
      const s = this.find(id)!;
      const isOver = this.refuses(id, phone) !== null;
      const places = this.o.all<{ place: string }>(
        "SELECT place FROM board_pictures WHERE session = ? AND place IS NOT NULL ORDER BY place",
        id,
      );
      if (isOver && places.length === 0) return [];
      const turns = this.marksOf(id).map((t) => t.turn);
      const until = isOver ? { takes: null, until: null } : { takes: s.takes, until: s.until };
      return [{ id, began: s.began, ...until, places: places.map((p) => p.place), turns }];
    });
  }

  /** A picture for a place that has one already takes its place. */
  async save(
    phone: number,
    info: BoardPicture,
    { data, width, height }: { data: Buffer; width: number; height: number },
    from: number,
  ): Promise<Saved> {
    const { session, place, age, deletes, ...seen } = info;
    const print = createHash("sha256").update(data).digest("base64url");
    const refuses = (): Saved | null => {
      if (deletes !== this.o.deletesOf(phone)) return "deleted";
      if (this.o.all("SELECT 1 FROM deleted_prints WHERE print = ?", print).length > 0) return "deleted";
      const no = this.refuses(session, phone);
      if (no) return no;
      const { takes, bytes } = this.find(session)!;
      if (from - age > takes) return "gone";
      return bytes + data.length > SESSION_BYTES ? "enough" : null;
    };
    const no = refuses();
    if (no) return no;
    let before: string | undefined;
    const saved = await this.o.shelve({ data, print }, refuses, (id) => {
      // Whole seconds are enough, and say less.
      const taken = Math.floor((from - age) / 1000) * 1000;
      this.o.run("INSERT OR IGNORE INTO evenings (id, test_only) VALUES (?, 1)", session);
      this.o.run("INSERT OR IGNORE INTO visitor_evenings (evening) VALUES (?)", session);
      this.o.run(
        "INSERT INTO visitor_parts VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET first = MIN(first, excluded.first)",
        ...[session, phone, taken],
      );
      const at = turnOfPlace(place);
      this.o.run(
        "INSERT INTO pictures VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ...[id, session, phone, 1, at ? at.turn - 1 : 0, null, at ? "dart" : "empty", taken],
        ...[data.length, width, height, JSON.stringify({ ...seen, moved: false }), print],
      );
      [{ picture: before } = { picture: undefined }] = this.o.all<{ picture: string }>(
        "SELECT picture FROM board_pictures WHERE session = ? AND place = ?",
        ...[session, place],
      );
      if (before) this.o.run("UPDATE board_pictures SET place = NULL WHERE picture = ?", before);
      this.o.run("INSERT INTO board_pictures VALUES (?, ?, ?)", id, session, place);
      this.o.run("UPDATE board_sessions SET begun = 1, bytes = bytes + ? WHERE id = ?", data.length, session);
      this.o.changed(session);
    });
    if (before) await this.o.delete({ id: before });
    return saved;
  }

  /** What a person pointed out in a turn. Another time takes the place of the one before. */
  mark(phone: number, { session, turn, ...marks }: BoardMarks): "saved" | "gone" | "deleted" {
    return this.o.transaction(() => {
      const no = this.refuses(session, phone);
      if (no) return no;
      // Without its picture a mark says nothing.
      const has = "SELECT 1 FROM board_pictures WHERE session = ? AND place = ?";
      if (turnOfPlace(marks.place)?.turn !== turn || this.o.all(has, session, marks.place).length === 0) return "gone";
      this.o.run("INSERT OR REPLACE INTO board_marks VALUES (?, ?, ?)", session, turn, JSON.stringify(marks));
      this.o.changed(session);
      return "saved";
    });
  }

  /** How long each part took. Each time all that is known by then. */
  took(phone: number, { session, ...times }: BoardTimes): boolean {
    if (this.refuses(session, phone)) return false;
    return this.o.run("UPDATE board_sessions SET times = ? WHERE id = ?", JSON.stringify(times), session) > 0;
  }

  /** All of it, also when it is over. Returns how many pictures. Null when it isn't this phone's. */
  async remove(id: string, phone: number): Promise<number | null> {
    if (this.find(id)?.phone !== phone) return null;
    // What is left for two days only says that nothing of it may come back.
    this.o.run("UPDATE board_sessions SET begun = 1, before = 0, times = NULL WHERE id = ?", id);
    return this.o.delete({ evening: id, phone });
  }

  infos(): Map<string, SessionInfo> {
    const rows = this.o.all<{ id: string; before: number; places: string | null }>(
      "SELECT id, before, (SELECT group_concat(place, ' ') FROM board_pictures WHERE session = s.id) AS places FROM board_sessions s",
    );
    return new Map(
      rows.map(({ id, before, places }) => {
        const all = (places ?? "").split(" ");
        const marked = this.marksOf(id);
        return [
          id,
          {
            photos: all.filter((place) => place.startsWith("photo-")).length,
            thrown: new Set(all.flatMap((place) => turnOfPlace(place)?.turn ?? [])).size,
            turns: marked.length,
            darts: marked.flatMap((t) => t.darts).filter(({ marks }) => marks.at(-1)!.mark !== null).length,
            before: before === 1,
          },
        ];
      }),
    );
  }

  details(id: string): SessionDetails {
    const places = this.o.all<{ picture: string; place: string }>(
      "SELECT picture, place FROM board_pictures WHERE session = ? AND place IS NOT NULL",
      id,
    );
    const [{ times } = { times: null }] = this.o.all<{ times: string | null }>(
      "SELECT times FROM board_sessions WHERE id = ?",
      id,
    );
    return {
      places: Object.fromEntries(places.map((p) => [p.picture, p.place])),
      marks: this.marksOf(id),
      times: times === null ? null : (JSON.parse(times) as SessionDetails["times"]),
    };
  }

  private marksOf(id: string): SessionDetails["marks"] {
    return this.o
      .all<{ turn: number; marks: string }>("SELECT turn, marks FROM board_marks WHERE session = ? ORDER BY turn", id)
      .map(({ turn, marks }) => ({ turn, ...(JSON.parse(marks) as Omit<BoardMarks, "session" | "turn">) }));
  }

  /** A session stays for as long as there is something of it, and a link as long as a session began with it. */
  forgetOld(): void {
    const now = this.o.now();
    this.o.run("DELETE FROM board_sessions WHERE until < ? AND id NOT IN (SELECT id FROM evenings)", now);
    this.o.run("UPDATE darts_links SET token = NULL WHERE until < ? AND token IS NOT NULL", now - TAKES_MS - MARKS_MS);
    this.o.run("DELETE FROM darts_links WHERE token IS NULL AND id NOT IN (SELECT link FROM board_sessions)");
  }
}
