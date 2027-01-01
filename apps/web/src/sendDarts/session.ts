import {
  BOARD_MARKS_MS,
  BOARD_TAKES_MS,
  BOARD_TURNS,
  NAMES_PHONE,
  packBoardPicture,
  turnOfPlace,
  type BoardPhone,
} from "@knurl/protocol/board-session";
import { TRAINING_CONTENT_TYPE, type Told } from "@knurl/protocol/training";
import { askTraining, TrainingError } from "../training/trainingApi";
import type { Ai } from "../training/whoSees";
import {
  labelOf,
  type Cupboard,
  type KeptPicture,
  type KeptSession,
  type PictureLabel,
  type Seen,
  type Step,
} from "./kept";

/** Of one turn: the last one always, with all its darts. */
export const MOST_OF_TURN = 5;
export const TURNS = 5;
export const PHOTOS = 4;
const RETRY_MS = 5000;
const RETRY_MAX_MS = 5 * 60_000;
/** A limit of a minute goes by while people go on. One of a day doesn't. */
const LONG_MS = 10 * 60_000;
const GIVE_UP_MS = 60_000;
/** The page stops so long before the server does. What came in a second too late would end the session for all the rest. */
const EARLY_MS = 5 * 60_000;
/** The version of the app, as the server takes it. */
const APP = __KNURL_VERSION__.replace(/[^\w.-]/g, "-").slice(0, 40);

/**
 * Why nothing goes to the server now. "offline": it tries again by itself. "closed": the link was stopped, or the time is
 * over. "full": no room on the server. "enough": for one session, or for one day. "refused": the server didn't take some
 * of them, such as an older version that runs for a while. Those stay here. "held": somebody wanted to delete the session,
 * and that didn't work.
 */
export type Trouble = "offline" | "closed" | "full" | "enough" | "refused" | "held";
export interface SendState {
  /** Null: none, or none any more. */
  session: KeptSession | null;
  /** On this phone. */
  pictures: readonly PictureLabel[];
  trouble: Trouble | null;
  /** How many still have to go, of those that somebody chose to send. */
  waiting: number;
  /** The last pictures of the camera are still on their way to the phone's storage. Until then nobody has seen all of them. */
  saving: boolean;
}

/** What the server says of a session of this phone. */
export interface SessionThere {
  id: string;
  began: number;
  takes: number | null;
  until: number | null;
  places: string[];
  turns: number[];
  /** Who was named before its yes. Absent from a server of before that. */
  ai?: Ai;
}

export interface Options {
  cupboard: Cupboard;
  /** The phone's key. It is kept before the server hears of it, so that the phone can always delete. */
  key: () => Promise<string>;
  /** The browser closed the page before this one while its camera was on, such as an iPhone without enough memory. */
  wasClosed?: () => boolean;
  /** What kind of phone this is. Only asked after a yes to a text that names it. */
  phone?: () => Promise<BoardPhone>;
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
  state: SendState = { session: null, pictures: [], trouble: null, waiting: 0, saving: false };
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
  /** The server is asked to delete all of it. */
  private deleting = false;
  /** What the server didn't take. */
  private readonly refused = new Set<number>();
  private saves = 0;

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
    const waiting = this.state.pictures.filter((p) => p.place !== null).length;
    this.state = { ...this.state, waiting };
    if (this.state.session?.holds && waiting > 0 && !this.deleting) this.state.trouble = "held";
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
    const next = { ...session, ...(this.o.wasClosed?.() && { small: true as const }) };
    const has = pictures.some((p) => p.turn === session.turn && p.place === null && !p.empty);
    if (session.step === "throw" || (session.step === "stand" && has)) {
      // Nobody knows what was thrown or taken out meanwhile. What it has is of one go, and that stays one turn.
      next.doubts = has ? "kept" : "again";
      if (has) next.turn++;
      if (next.turn > next.turns) next.step = "look";
    }
    await cupboard.saveSession(next);
    this.update({ session: next, pictures });
    this.next();
    return next;
  }

  /** After a yes. Fails with a TrainingError, and then nothing is kept. */
  async begin(token: string, before: boolean, told: Told): Promise<void> {
    const key = await this.o.key();
    const id = newId();
    const body = { key, session: id, before, told };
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
        told,
        deletes: begun.deletes,
        takes: from + BOARD_TAKES_MS - EARLY_MS,
        until: from + BOARD_TAKES_MS + BOARD_MARKS_MS - EARLY_MS,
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
  async change(
    next: Partial<Pick<KeptSession, "step" | "photos" | "turn" | "turns" | "doubts" | "camera">>,
  ): Promise<void> {
    const { session } = this.state;
    if (session) await this.keep({ ...session, ...next });
  }
  goTo = (step: Step): Promise<void> => this.change({ step });

  /** The next turn without pictures, here or on the server. Null after the last one that a session has. */
  nextTurn(): number | null {
    const { session, pictures } = this.state;
    if (!session) return null;
    const had = [
      ...session.sent.map((place) => turnOfPlace(place)?.turn ?? 0),
      ...pictures.filter((p) => !p.empty).map((p) => p.turn),
    ];
    const next = Math.max(session.turn, ...had.map((turn) => turn + 1));
    return next > BOARD_TURNS ? null : next;
  }
  /** Five more, or as many as there can be. */
  async throwMore(): Promise<void> {
    const turn = this.nextTurn();
    if (turn === null) return;
    // What was said of the turn before that isn't of this one any more, but its darts can still be in the board.
    const doubts = this.state.session?.doubts ? "next" : null;
    await this.change({ step: "stand", turn, turns: Math.min(BOARD_TURNS, turn + TURNS - 1), doubts });
  }

  /** The camera stopped, and this is ready once its last pictures are kept. */
  async saved(all: Promise<void>): Promise<void> {
    this.saves++;
    this.update({ saving: true });
    await all.catch(() => undefined);
    this.saves--;
    this.update({ saving: this.saves > 0 });
  }

  /** Nothing is asked or kept of it after a yes to a text that didn't name it. */
  async usedCamera(ask: () => Promise<BoardPhone["camera"]>): Promise<void> {
    const { session } = this.state;
    if (!session || session.told.text < NAMES_PHONE) return;
    const camera = await ask().catch(() => undefined);
    if (camera && this.state.session?.id === session.id) await this.change({ camera });
  }

  private async keep(session: KeptSession): Promise<void> {
    this.update({ session });
    await this.queue(() => this.o.cupboard.saveSession(session));
  }

  /** How long a part took. More of the same part adds up. */
  async took(part: keyof KeptSession["times"], ms: number): Promise<void> {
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

  /** Just before the first dart of a turn. It waits for somebody to see it, with those of the turn. */
  async addEmpty(turn: number, picture: { jpeg: ArrayBuffer; seen: Seen; at: number }): Promise<void> {
    const old = this.emptyOf(turn);
    await this.add({ ...picture, turn, empty: true, place: null });
    await this.remove(old.map((p) => p.id));
    if (this.state.session?.doubts) await this.change({ doubts: null });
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

  /** With darts in them. */
  /** The turns of which there is a picture that isn't sent yet. */
  turnsHere = (): number[] => [
    ...new Set(this.state.pictures.filter((p) => p.place === null && !p.empty).map((p) => p.turn)),
  ];
  ofTurn = (turn: number): PictureLabel[] => this.state.pictures.filter((p) => p.turn === turn && !p.empty);
  emptyOf = (turn: number): PictureLabel[] => this.state.pictures.filter((p) => p.turn === turn && p.empty);

  private async add(picture: Omit<KeptPicture, "id">): Promise<void> {
    // The server would say that it's over, and nothing of it would go any more.
    if (this.now() > (this.state.session?.takes ?? 0)) return;
    const kept = { ...picture, id: ++this.lastId };
    await this.queue(() => this.o.cupboard.save(kept));
    this.update({ pictures: [...this.state.pictures, labelOf(kept)] });
  }

  read = (id: number): Promise<KeptPicture | undefined> => this.queue(() => this.o.cupboard.read(id));

  async remove(ids: readonly number[]): Promise<void> {
    if (ids.length === 0) return;
    this.update({ pictures: this.state.pictures.filter((p) => !ids.includes(p.id)) });
    await this.queue(() => this.o.cupboard.remove([...ids]));
  }

  /** When the first of those that still have to go is deleted here. */
  goesAt(): number {
    const { session, pictures } = this.state;
    const waiting = pictures.filter((p) => p.place !== null).map((p) => p.at + BOARD_MARKS_MS);
    return Math.min(session?.until ?? 0, ...waiting);
  }

  /** Somebody saw all of them, and sends them. Only now they have a place, so none is left open. */
  async sendTurns(): Promise<void> {
    const { session, saving } = this.state;
    if (!session || saving) return;
    const places = new Map<number, string>();
    for (let turn = 1; turn <= BOARD_TURNS; turn++) {
      const [darts, empty] = [this.ofTurn(turn), this.emptyOf(turn)];
      // Without darts it says nothing, and nobody saw it.
      if (darts.length === 0) await this.remove(empty.map((p) => p.id));
      else [...empty, ...darts].forEach((p, i) => places.set(p.id, `turn-${turn}-${i + 1 - empty.length}`));
    }
    for (const [id, place] of places) {
      const picture = await this.read(id);
      // Somebody can delete one while this goes on. Saved after that, it would be back.
      await this.queue(async () => {
        if (picture && this.state.pictures.some((p) => p.id === id)) await this.o.cupboard.save({ ...picture, place });
      });
    }
    this.update({
      pictures: this.state.pictures.map((p) => ({ ...p, place: p.place ?? places.get(p.id) ?? null })),
    });
    await this.sendAfterAll();
    await this.goTo("sent");
    this.next();
  }

  /** Somebody doesn't want to delete it any more. */
  async sendAfterAll(): Promise<void> {
    const { session } = this.state;
    if (!session?.holds) return;
    await this.keep({ ...session, holds: false });
    this.update({ trouble: null });
    this.tryAgain();
  }

  /** There is a connection again, or the page is back. */
  tryAgain(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.failures = 0;
    this.refused.clear();
    if (this.state.trouble === "offline" || this.state.trouble === "refused") this.update({ trouble: null });
    this.next();
  }

  /** The page closes. What waits goes the next time. */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private next(): void {
    const { session, pictures, trouble } = this.state;
    if (!session || session.holds || this.stopped || this.deleting || this.sending || this.timer !== undefined) return;
    if (trouble !== null && trouble !== "offline" && trouble !== "refused") return;
    const waiting = pictures.filter((p) => p.place !== null);
    const first = waiting.find((p) => !this.refused.has(p.id));
    if (!first) {
      if (waiting.length > 0 && trouble === null) this.update({ trouble: "refused" });
      return;
    }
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
    // Somebody ended the session meanwhile, or is about to.
    if (this.state.session?.id !== session.id || (this.deleting && answer?.status !== 201)) return;
    if (!answer) {
      this.update({ trouble: "offline" });
      return this.later();
    }
    const { status, wait } = answer;
    if (status === 201) {
      this.failures = 0;
      this.cameAgain = false;
      const { session: now } = this.state;
      await this.keep({ ...now, sent: [...new Set([...now.sent, label.place!])] });
      await this.remove([label.id]);
      this.update({ trouble: null });
      if (this.state.waiting === 0) await this.sayTimes();
      return;
    }
    // Perhaps another version of the server does. Nobody chose to throw it away.
    if (status === 400) return void this.refused.add(label.id);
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
  private async comeAgain({ id, key, token, before, told }: KeptSession): Promise<void> {
    this.cameAgain = true;
    try {
      const body = { key, session: id, before, told };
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

  /**
   * To say later how long each part takes, and on what kind of phone. Only after a picture has arrived, and about the camera
   * only after one of a turn. It's no matter when it doesn't arrive.
   */
  private async sayTimes(): Promise<void> {
    const named = (this.state.session?.told.text ?? 0) >= NAMES_PHONE;
    const kind = named ? await this.o.phone?.().catch(() => undefined) : undefined;
    const { session } = this.state;
    if (!session || (!kind && Object.keys(session.times).length === 0)) return;
    const { camera, sent } = session;
    const phone = kind && { ...kind, ...(camera && sent.some((place) => turnOfPlace(place)) && { camera }) };
    const body = { session: session.id, ...session.times, ...(phone && { phone }) };
    await askTraining({ key: session.key }, "POST", "/sessions/times", body).catch(() => undefined);
  }

  /** Nothing more comes of it. What was sent stays there, and what wasn't goes from this phone. */
  async end(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.update({ session: null, pictures: [], trouble: null });
    await this.queue(() => this.o.cupboard.clear());
  }

  /**
   * From the server too. Fails with a TrainingError, and then all of it is still there, and here too: otherwise nobody could
   * see what is left, or try again. From then on nothing more goes, also not after a reload, until somebody says so. What was
   * on its way is refused by the server once it's deleted.
   */
  async deleteSession(id: string, key: string): Promise<void> {
    const isThis = this.state.session?.id === id;
    this.deleting = isThis;
    if (isThis && this.state.waiting > 0) await this.keep({ ...this.state.session!, holds: true });
    try {
      await askTraining({ key }, "POST", "/sessions/delete", { session: id });
      if (isThis) await this.end();
    } finally {
      this.deleting = false;
      this.update({});
    }
  }
}

/** All that this phone sent and is still there. */
export const sessionsThere = async (key: string): Promise<SessionThere[]> =>
  (await askTraining<{ sessions: SessionThere[] }>({ key }, "GET", "/sessions")).sessions;
