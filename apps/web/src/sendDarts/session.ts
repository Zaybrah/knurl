import {
  BOARD_MARKS_MS,
  BOARD_TAKES_MS,
  BOARD_TURNS,
  packBoardPicture,
  type BoardTimes,
} from "@knurl/protocol/board-session";
import { TRAINING_CONTENT_TYPE } from "@knurl/protocol/training";
import { askTraining, TrainingError } from "../training/trainingApi";
import type { Cupboard, KeptPicture, KeptSession, PictureLabel, Seen, Step } from "./kept";

/** Of one turn: the last one always, with all its darts. */
export const MOST_OF_TURN = 5;
export const TURNS = 5;
export const PHOTOS = 4;
const RETRY_MS = 5000;
const RETRY_MAX_MS = 5 * 60_000;
/** A limit of a minute goes by while people go on. One of a day doesn't. */
const LONG_MS = 10 * 60_000;
const GIVE_UP_MS = 60_000;
/** The version of the app, as the server takes it. */
const APP = __KNURL_VERSION__.replace(/[^\w.-]/g, "-").slice(0, 40);

/**
 * Why nothing goes to the server now. "offline": it tries again by itself. "closed": the link was stopped, or the time is
 * over. "full": no room on the server. "enough": for one session, or for one day.
 */
export type Trouble = "offline" | "closed" | "full" | "enough";
export interface SendState {
  /** Null: none, or none any more. */
  session: KeptSession | null;
  /** On this phone. */
  pictures: readonly PictureLabel[];
  trouble: Trouble | null;
  /** How many still have to go, of those that somebody chose to send. */
  waiting: number;
}

/** What the server says of a session of this phone. */
export interface SessionThere {
  id: string;
  began: number;
  takes: number | null;
  until: number | null;
  places: string[];
  turns: number[];
}

export interface Options {
  cupboard: Cupboard;
  /** The phone's key. It is kept before the server hears of it, so that the phone can always delete. */
  key: () => Promise<string>;
  /** The browser closed the page before this one while its camera was on, such as an iPhone without enough memory. */
  wasClosed?: () => boolean;
  now?: () => number;
  fetch?: typeof fetch;
}

const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * A board session on this phone. A photo goes to the server once somebody chose to use it, and the pictures of the turns
 * only after somebody saw them all. Until then they are here, and after two days they are deleted.
 */
export class SendDarts {
  state: SendState = { session: null, pictures: [], trouble: null, waiting: 0 };
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;
  private readonly fetch: typeof fetch;
  private work: Promise<unknown> = Promise.resolve();
  private sending = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private lastId = 0;
  private stopped = false;
  /** The phone came in again since the last picture that went well. */
  private cameAgain = false;

  constructor(private readonly o: Options) {
    this.now = o.now ?? Date.now;
    this.fetch = o.fetch ?? ((...a) => fetch(...a));
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly get = (): SendState => this.state;

  private update(next: Partial<SendState>): void {
    this.state = { ...this.state, ...next };
    this.state = { ...this.state, waiting: this.state.pictures.filter((p) => p.place !== null).length };
    for (const listener of this.listeners) listener();
  }

  /** One after another: two of them can't each keep half. */
  private queue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.work.then(work);
    this.work = next.catch(() => undefined);
    return next;
  }

  /** What is here from before. What is too old goes first, without being shown. */
  async open(): Promise<KeptSession | null> {
    const { cupboard } = this.o;
    const session = await cupboard.session();
    if (!session || this.now() > session.until) {
      await cupboard.clear();
      return null;
    }
    const all = (await cupboard.labels()).sort((a, b) => a.id - b.id);
    const pictures = all.filter((p) => this.now() - p.at <= BOARD_MARKS_MS);
    await cupboard.remove(all.filter((p) => !pictures.includes(p)).map((p) => p.id));
    this.lastId = pictures.at(-1)?.id ?? 0;
    const next = this.o.wasClosed?.() ? { ...session, small: true as const } : session;
    if (next !== session) await cupboard.saveSession(next);
    this.update({ session: next, pictures });
    this.next();
    return next;
  }

  /** After a yes. Fails with a TrainingError, and then nothing is kept. */
  async begin(token: string, before: boolean): Promise<void> {
    const key = await this.o.key();
    const id = newId();
    const body = { key, session: id, before };
    type Begun = { deletes: number };
    // The phone's own clock can be wrong: what counts is how long it is from now.
    const from = this.now();
    const ask = () => askTraining<Begun>({ link: token }, "POST", "/sessions", body);
    // Asked twice it's the same session, for when the answer got lost.
    const begun = await ask().catch((e: unknown) => {
      if (e instanceof TrainingError && e.problem === "offline") return ask();
      throw e;
    });
    const session: KeptSession = {
      ...{
        id,
        key,
        token,
        before,
        deletes: begun.deletes,
        takes: from + BOARD_TAKES_MS,
        until: from + BOARD_TAKES_MS + BOARD_MARKS_MS,
      },
      step: before ? "stand" : "photos",
      ...{ photos: before ? PHOTOS : 0, turn: 1, turns: TURNS, sent: [], times: {} },
    };
    await this.queue(async () => {
      await this.o.cupboard.clear();
      await this.o.cupboard.saveSession(session);
    });
    this.update({ session, pictures: [], trouble: null });
  }

  /** Something of the session itself. */
  async change(next: Partial<Pick<KeptSession, "step" | "photos" | "turn" | "turns" | "small">>): Promise<void> {
    const { session } = this.state;
    if (session) await this.keep({ ...session, ...next });
  }
  goTo = (step: Step): Promise<void> => this.change({ step });

  private async keep(session: KeptSession): Promise<void> {
    this.update({ session });
    await this.queue(() => this.o.cupboard.saveSession(session));
  }

  /** How long a part took. More of the same part adds up. */
  async took(part: keyof Omit<BoardTimes, "session">, ms: number): Promise<void> {
    const { session } = this.state;
    if (!session) return;
    const seconds = Math.min(200_000, (session.times[part] ?? 0) + Math.max(0, Math.round(ms / 1000)));
    await this.keep({ ...session, times: { ...session.times, [part]: seconds } });
  }

  /** A picture of the empty board. Another one for the same place comes instead. */
  async addPhoto(place: string, picture: { jpeg: ArrayBuffer; seen: Seen; at: number }): Promise<void> {
    const old = this.state.pictures.filter((p) => p.place === place);
    await this.add({ ...picture, turn: 0, place });
    await this.remove(old.map((p) => p.id));
    this.next();
  }

  /** The one from where the phone stands. It waits for somebody to see it, with those of the turns. */
  async addEmpty(picture: { jpeg: ArrayBuffer; seen: Seen; at: number }): Promise<void> {
    const old = this.state.pictures.filter((p) => p.turn === 0 && p.place === null);
    await this.add({ ...picture, turn: 0, place: null });
    await this.remove(old.map((p) => p.id));
  }

  /** `instead`: the same darts as in the last one of this turn, and this is the better one. */
  async addOfTurn(
    turn: number,
    picture: { jpeg: ArrayBuffer; seen: Seen; at: number },
    instead = false,
  ): Promise<void> {
    await this.add({ ...picture, turn, place: null });
    const all = this.ofTurn(turn);
    // Of the others the one goes that is nearest to the one after it: that shows the least that isn't in another one.
    const gaps = all.slice(1, -1).map((p, i) => ({ id: p.id, gap: all[i + 2]!.at - p.at }));
    const nearest = gaps.sort((a, b) => a.gap - b.gap)[0];
    if (instead && all.length > 1) await this.remove([all.at(-2)!.id]);
    else if (all.length > MOST_OF_TURN && nearest) await this.remove([nearest.id]);
  }

  ofTurn = (turn: number): PictureLabel[] =>
    this.state.pictures.filter((p) => p.turn === turn && (turn > 0 || p.place === null));

  private async add(picture: Omit<KeptPicture, "id">): Promise<void> {
    // The server would say that it's over, and nothing of it would go any more.
    if (this.now() > (this.state.session?.takes ?? 0)) return;
    const kept = { ...picture, id: ++this.lastId };
    await this.queue(() => this.o.cupboard.save(kept));
    const { id, turn, place, at } = kept;
    this.update({ pictures: [...this.state.pictures, { id, turn, place, at }] });
  }

  read = (id: number): Promise<KeptPicture | undefined> => this.queue(() => this.o.cupboard.read(id));

  async remove(ids: readonly number[]): Promise<void> {
    if (ids.length === 0) return;
    this.update({ pictures: this.state.pictures.filter((p) => !ids.includes(p.id)) });
    await this.queue(() => this.o.cupboard.remove([...ids]));
  }

  /** Somebody saw all of them, and sends them. Only now they have a place, so none is left open. */
  async sendTurns(): Promise<void> {
    const { session } = this.state;
    if (!session) return;
    const places = new Map<number, string>();
    for (const p of this.ofTurn(0)) places.set(p.id, "before");
    for (let turn = 1; turn <= BOARD_TURNS; turn++)
      this.ofTurn(turn).forEach((p, i) => places.set(p.id, `turn-${turn}-${i + 1}`));
    for (const [id, place] of places) {
      const picture = await this.read(id);
      if (picture) await this.queue(() => this.o.cupboard.save({ ...picture, place }));
    }
    this.update({
      pictures: this.state.pictures.map((p) => ({ ...p, place: p.place ?? places.get(p.id) ?? null })),
    });
    await this.goTo("sent");
    this.next();
  }

  /** There is a connection again, or the page is back. */
  tryAgain(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.failures = 0;
    if (this.state.trouble === "offline") this.update({ trouble: null });
    this.next();
  }

  /** The page closes. What waits goes the next time. */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private next(): void {
    const { session, pictures, trouble } = this.state;
    if (!session || this.stopped || this.sending || this.timer !== undefined) return;
    if (trouble !== null && trouble !== "offline") return;
    const first = pictures.find((p) => p.place !== null);
    if (!first) return;
    this.sending = true;
    void this.send(session, first)
      // The phone is full, or its storage is gone.
      .catch(() => this.later())
      .then(() => {
        this.sending = false;
        this.next();
      });
  }

  private later(ms = Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** this.failures++)): void {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.next();
    }, ms);
  }

  private async send(session: KeptSession, label: PictureLabel): Promise<void> {
    const picture = await this.read(label.id);
    if (!picture) return this.update({ pictures: this.state.pictures.filter((p) => p.id !== label.id) });
    const answer = await this.post(session, picture);
    if (!answer) {
      this.update({ trouble: "offline" });
      return this.later();
    }
    const { status, wait } = answer;
    if (status === 201) {
      this.failures = 0;
      this.cameAgain = false;
      const now = this.state.session;
      // Somebody ended the session meanwhile.
      if (now?.id !== session.id) return;
      await this.keep({ ...now, sent: [...new Set([...now.sent, label.place!])] });
      await this.remove([label.id]);
      this.update({ trouble: null });
      if (this.state.waiting === 0) await this.sayTimes();
      return;
    }
    // The server will never take this one.
    if (status === 400) return this.remove([label.id]);
    if (status === 401 && !this.cameAgain) return this.comeAgain(session);
    if (status === 507) return this.update({ trouble: "full" });
    if (status === 413) return this.update({ trouble: "enough" });
    if (status === 429)
      return wait * 1000 > LONG_MS ? this.update({ trouble: "enough" }) : this.later((wait || 60) * 1000);
    if (status === 401 || status === 403 || status === 410) return this.close();
    this.update({ trouble: "offline" });
    this.later();
  }

  /** Somebody stopped this phone, such as on /training/phone. That was about saving pictures in games. */
  private async comeAgain({ id, key, token, before }: KeptSession): Promise<void> {
    this.cameAgain = true;
    try {
      const body = { key, session: id, before };
      const { deletes } = await askTraining<{ deletes: number }>({ link: token }, "POST", "/sessions", body);
      await this.keep({ ...this.state.session!, deletes });
    } catch (e) {
      const { problem } = e instanceof TrainingError ? e : { problem: "failed" };
      if (problem === "offline" || problem === "too-many") {
        this.cameAgain = false;
        this.update({ trouble: "offline" });
        return this.later();
      }
      await this.close();
    }
  }

  /** Nothing new is taken any more, so what isn't sent goes. */
  private async close(): Promise<void> {
    this.update({ trouble: "closed" });
    await this.remove(this.state.pictures.map((p) => p.id));
  }

  /** Null without an answer, or when it isn't Knurl that answers. */
  private async post(
    { id, key, deletes }: KeptSession,
    { place, at, seen, jpeg }: KeptPicture,
  ): Promise<{ status: number; wait: number } | null> {
    const age = Math.max(0, Math.round(this.now() - at));
    const info = { session: id, place: place!, age, deletes, ...seen, app: APP };
    try {
      const res = await this.fetch("/api/training/sessions/pictures", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": TRAINING_CONTENT_TYPE },
        body: packBoardPicture(info, new Uint8Array(jpeg)),
        cache: "no-store",
        signal: AbortSignal.timeout(GIVE_UP_MS),
      });
      const says = (await res.json().catch(() => null)) as { error?: unknown } | null;
      if (!res.ok && typeof says?.error !== "string") return null;
      return { status: res.status, wait: Number(res.headers.get("retry-after")) };
    } catch {
      return null;
    }
  }

  /** Only numbers, to say later how long each part takes. It's no matter when they don't arrive. */
  private async sayTimes(): Promise<void> {
    const { session } = this.state;
    if (!session || Object.keys(session.times).length === 0) return;
    const body = { session: session.id, ...session.times };
    await askTraining({ key: session.key }, "POST", "/sessions/times", body).catch(() => undefined);
  }

  /** Nothing more comes of it. What was sent stays there, and what wasn't goes from this phone. */
  async end(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.update({ session: null, pictures: [], trouble: null });
    await this.queue(() => this.o.cupboard.clear());
  }

  /** From the server too. Fails with a TrainingError, and then all of it is still there. */
  async deleteSession(id: string, key: string): Promise<void> {
    // First here: one that is on its way would come back otherwise. The server refuses that too.
    if (this.state.session?.id === id) await this.end();
    await askTraining({ key }, "POST", "/sessions/delete", { session: id });
  }
}

/** All that this phone sent and is still there. */
export const sessionsThere = async (key: string): Promise<SessionThere[]> =>
  (await askTraining<{ sessions: SessionThere[] }>({ key }, "GET", "/sessions")).sessions;
