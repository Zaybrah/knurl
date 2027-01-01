import {
  BOARD_MARKS_MS,
  BOARD_TAKES_MS,
  NAMES_PHONE,
  turnOfPlace,
  type BoardMarks,
  type BoardPhone,
  type BoardPicture,
  type BoardTimes,
} from "@knurl/protocol/board-session";
import { OLD_TEXT, type Told } from "@knurl/protocol/training";
import { createHash, randomBytes } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import type { Saved } from "./training-store";

const DAY = 24 * 3_600_000;
/** A picture can seem to be made a little before the session: what the phone says is from before it was on its way. */
const ON_ITS_WAY_MS = 10 * 60_000;
/** Sessions never take more of the room for visitors than this: the rest is for those who save pictures in games. */
const MOST_OF_ROOM = 0.8;
const SESSIONS_PER_DAY = 3;
/** A picture of a turn, and not only of the empty board before it. */
const OF_DARTS = /turn-\d+-[1-9]/;
/** 20 turns and the photos of a sharp camera are about 45 MB. Also what was replaced by a better one counts. */
const SESSION_BYTES = 80e6;

export interface DartsLink {
  token: string;
  until: number;
  /** How many sessions it is for, and how many began with it. */
  most: number;
  used: number;
}
/**
 * How far the sessions of the link are. `busy`: pictures can still be made, and nobody knows whether somebody is done. That
 * time is over: `complete`: something of it was sent. `nothing`: there is nothing of it, because nothing was sent or all of it
 * was deleted.
 */
export type Progress = Record<"complete" | "busy" | "nothing", number>;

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
  /** On what kind of phone. "old": the yes was to a text that didn't name that. Null: nothing came in about it. */
  phone: BoardPhone | "old" | null;
}
type Times = Omit<BoardTimes, "session" | "phone">;
export interface SessionDetails {
  /** Which picture is which. */
  places: Record<string, string>;
  marks: Omit<BoardMarks, "session">[];
  times: Times | null;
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
  /** Who was named before this yes, besides the owner. */
  ai: string | null;
}

/** What it needs of the store that it is a part of. */
interface Shelf {
  now: () => number;
  run: (sql: string, ...values: SQLInputValue[]) => number;
  all: <T>(sql: string, ...values: SQLInputValue[]) => T[];
  transaction: <T>(work: () => T) => T;
  /** The phone with this key, also when it's off. */
  phoneOf: (key: string) => number | null;
  letIn: (key: string) => { id: number; deletes: number } | "no";
  /** What there is for visitors, and what of that is free. */
  room: () => { most: number; free: number };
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
    const all = this.o.all<{ takes: number; left: number; begun: number }>(
      `SELECT s.takes, s.begun, s.id IN (SELECT id FROM evenings) AS left
         FROM board_sessions s JOIN darts_links l ON l.id = s.link WHERE l.token IS NOT NULL AND l.until > ?`,
      now,
    );
    const out: Progress = { complete: 0, busy: 0, nothing: 0 };
    for (const { takes, left, begun } of all) {
      if (now <= takes && (left || !begun)) out.busy++;
      else if (left) out.complete++;
    }
    // Not counted one by one: a session of which there is nothing is forgotten after a while.
    return { ...out, nothing: (this.link()?.used ?? 0) - out.complete - out.busy };
  }

  /** How much can still come in with sessions. */
  room(): number {
    const { most, free } = this.o.room();
    const [{ bytes } = { bytes: 0 }] = this.o.all<{ bytes: number }>(
      "SELECT COALESCE(SUM(size), 0) AS bytes FROM pictures WHERE id IN (SELECT picture FROM board_pictures)",
    );
    return Math.max(0, Math.min(free, MOST_OF_ROOM * most - bytes));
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

  /** "no": the owner decides about this phone. "enough": too many sessions in a day. */
  begin(
    token: string,
    key: string,
    { id, before, told = OLD_TEXT }: { id: string; before: boolean; told?: Told },
  ): { takes: number; until: number; phone: number; deletes: number } | "closed" | "no" | "enough" | "taken" {
    return this.o.transaction(() => {
      const again = this.find(id);
      if (!again && !this.opens(token)) return "closed";
      // First, so that asking for somebody else's makes no phone.
      if (again && again.phone !== this.o.phoneOf(key)) return "taken";
      // From a page that shows another text by now. It never counts for more than it did.
      if (again)
        this.o.run(
          "UPDATE board_sessions SET yes_text = ?, yes_ai = ? WHERE id = ? AND (yes_text <> ? OR yes_ai IS NOT ?)",
          ...[OLD_TEXT.text, OLD_TEXT.ai, id, told.text, told.ai],
        );
      const phone = this.o.letIn(key);
      if (phone === "no") return "no";
      const { id: number, deletes } = phone;
      if (again) return { takes: again.takes, until: again.until, phone: number, deletes };
      if (this.o.all("SELECT 1 FROM evenings WHERE id = ?", id).length > 0) return "taken";
      const now = this.o.now();
      const today = this.o.all("SELECT 1 FROM board_sessions WHERE phone = ? AND began > ?", number, now - DAY);
      if (today.length >= SESSIONS_PER_DAY) return "enough";
      const takes = now + BOARD_TAKES_MS;
      const until = takes + BOARD_MARKS_MS;
      this.o.run(
        `INSERT INTO board_sessions (id, phone, link, before, began, takes, until, yes_text, yes_ai)
           SELECT ?, ?, id, ?, ?, ?, ?, ?, ? FROM darts_links WHERE token = ?`,
        ...[id, number, Number(before), now, takes, until, told.text, told.ai, token],
      );
      this.o.run("UPDATE darts_links SET used = used + 1 WHERE token = ?", token);
      return { takes, until, phone: number, deletes };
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
    const ids = this.o.all<{ id: string; ai: string | null }>(
      "SELECT id, yes_ai AS ai FROM board_sessions WHERE phone = ? ORDER BY began DESC",
      phone,
    );
    return ids.flatMap(({ id, ai }) => {
      const s = this.find(id)!;
      const isOver = this.refuses(id, phone) !== null;
      const places = this.o.all<{ place: string }>(
        "SELECT place FROM board_pictures WHERE session = ? AND place IS NOT NULL ORDER BY place",
        id,
      );
      if (isOver && places.length === 0) return [];
      const turns = this.marksOf(id).map((t) => t.turn);
      const until = isOver ? { takes: null, until: null } : { takes: s.takes, until: s.until };
      return [{ id, began: s.began, ...until, places: places.map((p) => p.place), turns, ai }];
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
      const { began, takes, bytes } = this.find(session)!;
      // Also what says that it's from long before: then it can't be of this session.
      if (from - age > takes || from - age < began - ON_ITS_WAY_MS) return "gone";
      if (bytes + data.length > SESSION_BYTES) return "enough";
      return data.length > this.room() ? "full" : null;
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
        ...[id, session, phone, 1, at ? at.turn - 1 : 0, null, at && at.nth > 0 ? "dart" : "empty", taken],
        ...[data.length, width, height, JSON.stringify({ ...seen, moved: false }), print],
      );
      [{ picture: before } = { picture: undefined }] = this.o.all<{ picture: string }>(
        "SELECT picture FROM board_pictures WHERE session = ? AND place = ?",
        ...[session, place],
      );
      if (before) this.o.run("UPDATE board_pictures SET place = NULL WHERE picture = ?", before);
      this.o.run("INSERT INTO board_pictures VALUES (?, ?, ?)", id, session, place);
      this.o.run(
        "INSERT INTO told SELECT ?, yes_text, yes_ai FROM board_sessions WHERE id = ? AND yes_text > 1",
        ...[id, session],
      );
      // What was pointed out in the one before says nothing about this one.
      this.o.run("DELETE FROM board_marks WHERE session = ? AND json_extract(marks, '$.place') = ?", session, place);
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

  /**
   * How long each part took, and on what kind of phone. Each time all that is known by then. The phone only after a yes to a
   * text that named it, and only with a picture: of somebody who sent nothing, nothing is kept. Its camera only with a turn.
   */
  took(phone: number, { session, phone: kind, ...times }: BoardTimes): boolean {
    if (this.refuses(session, phone)) return false;
    const { text, places } = this.o.all<{ text: number; places: string | null }>(
      `SELECT yes_text AS text, (SELECT group_concat(place, ' ') FROM board_pictures WHERE session = s.id) AS places
         FROM board_sessions s WHERE id = ?`,
      session,
    )[0]!;
    const all: Omit<BoardTimes, "session"> = times;
    if (kind && text >= NAMES_PHONE && places !== null) {
      const { camera, ...rest } = kind;
      all.phone = { ...rest, ...(camera && OF_DARTS.test(places) && { camera }) };
    }
    return this.o.run("UPDATE board_sessions SET times = ? WHERE id = ?", JSON.stringify(all), session) > 0;
  }

  /** All of it, also when it is over. Returns how many pictures. Null when it isn't this phone's. */
  async remove(id: string, phone: number): Promise<number | null> {
    if (this.find(id)?.phone !== phone) return null;
    // What is left for two days only says that nothing of it may come back.
    this.o.run("UPDATE board_sessions SET begun = 1, before = 0, times = NULL WHERE id = ?", id);
    return this.o.delete({ evening: id, phone });
  }

  /**
   * Nothing is left of a session, whoever deleted it: then what was said about it goes too. Its row stays until its time is
   * over, so that nothing of it comes back. And without a picture of a turn, nothing stays of the camera that made those.
   */
  forgetEmpty(): void {
    this.o.run(
      `UPDATE board_sessions SET before = 0, times = NULL
         WHERE begun = 1 AND (times IS NOT NULL OR before = 1) AND id NOT IN (SELECT id FROM evenings)`,
    );
    this.o.run(
      `UPDATE board_sessions SET times = json_remove(times, '$.phone.camera')
         WHERE json_extract(times, '$.phone.camera') IS NOT NULL
           AND id NOT IN (SELECT session FROM board_pictures WHERE place GLOB 'turn-*-[1-9]')`,
    );
  }

  infos(): Map<string, SessionInfo> {
    const rows = this.o.all<{ id: string; before: number; times: string | null; text: number; places: string | null }>(
      "SELECT id, before, times, yes_text AS text, (SELECT group_concat(place, ' ') FROM board_pictures WHERE session = s.id) AS places FROM board_sessions s",
    );
    return new Map(
      rows.map(({ id, before, times, text, places }) => {
        const all = (places ?? "").split(" ");
        const marked = this.marksOf(id);
        return [
          id,
          {
            photos: all.filter((place) => place.startsWith("photo-")).length,
            thrown: new Set(
              all.flatMap((place) => {
                const at = turnOfPlace(place);
                return at && at.nth > 0 ? [at.turn] : [];
              }),
            ).size,
            turns: marked.length,
            darts: marked.flatMap((t) => t.darts).filter(({ marks }) => marks.at(-1)!.mark !== null).length,
            before: before === 1,
            phone: text < NAMES_PHONE ? "old" : ((JSON.parse(times ?? "{}") as Partial<BoardTimes>).phone ?? null),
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
    const { phone: _, ...took } = (times === null ? {} : JSON.parse(times)) as Omit<BoardTimes, "session">;
    return {
      places: Object.fromEntries(places.map((p) => [p.picture, p.place])),
      marks: this.marksOf(id),
      times: times === null ? null : took,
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
    this.o.run(
      "UPDATE darts_links SET token = NULL WHERE until < ? AND token IS NOT NULL",
      now - BOARD_TAKES_MS - BOARD_MARKS_MS,
    );
    this.o.run("DELETE FROM darts_links WHERE token IS NULL AND id NOT IN (SELECT link FROM board_sessions)");
  }
}
