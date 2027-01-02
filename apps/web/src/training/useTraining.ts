import type { ServerMessage } from "@knurl/protocol";
import type { Told } from "@knurl/protocol/training";
import type { DetectorEvent } from "@knurl/protocol/detector";
import type { GameState } from "@knurl/rules";
import { useEffect, useState } from "react";
import { reportError } from "../errors";
import type { Look, Score } from "./chooser";
import type { Trouble } from "./outbox";
import { emptyWaiting, KEY, saveDeletes, savedKey, saveKey } from "./phone";
import type { OwnPhone } from "./trainingApi";
import type { LogEvents } from "../cameraLog";
import type { TrainingSession } from "./trainingSession";
import type { LostPage } from "../openNote";
import type { ConnectionStatus } from "../useRoom";

/** Only a phone with a key asks anything, so no other one loads this. */
const api = () => import("./trainingApi");

/** Sending has failed for this long before the sign says so. */
const LATE_MS = 5 * 60_000;
/** On slow Wi-Fi nothing is sent during a game, and then nothing else would tell that the phone was removed. */
const ASK_EVERY_MS = 60_000;
const ENTER_AGAIN_S = 15;
/** To wait for longer than this is for the rest of the day. */
const MANY_S = 3600;
/** Normally it takes less than a second. After this long something is wrong, and the phone has to say so. */
const LOAD_MS = 30_000;

export interface TrainingState {
  /** False once it was turned off at /training in another tab: then there is no switch any more. */
  known: boolean;
  /** Turned on with a link, by someone who has a page of his own for this phone. */
  link: boolean;
  /** Its own user turned it on, on the camera page. */
  visitor: boolean;
  /** This server asks visitors now. Without that a visitor's phone makes and sends nothing. */
  asks: boolean;
  /** It has room for more from them. */
  room: boolean;
  /** The AI services that the question has to name: see Ai. */
  ai: string | null;
  /** The browser closed the page twice, so a visitor's phone saves nothing: to save memory. */
  closedTwice: boolean;
  /** The switch. */
  saving: boolean;
  /**
   * False while the code that makes them is still loading, and after a stop until the room has heard of that. Nothing is
   * made then, so nothing may say that it is.
   */
  ready: boolean;
  /** Whether the camera log goes along. Null: this phone was turned on before that, and nobody answered yet. */
  logs: boolean | null;
  /** The log records now. */
  logging: boolean;
  /** Parts of the log that wait. */
  logsWaiting: number;
  /** When the last part of the log was made that the server has, as far as it is known. */
  logUntil: number | null;
  /** Whether what it sends may be trained on. Null when that isn't for this phone's user to say, or isn't known. */
  allows: boolean | null;
  /** How many of this phone's pictures the server has, or null when that isn't known. */
  sent: number | null;
  waiting: number;
  /** Some were thrown away, because this phone has no more room. */
  thrownAway: boolean;
  trouble: Trouble | null;
  /** No connection to the room, so no pictures for now. */
  paused: boolean;
  /** Whether the switch is on the page. "gone": not yet, or no longer. */
  control: "shown" | "gone" | "failed";
  /** Sending has failed for five minutes in a row. */
  late: boolean;
}

type PhoneAnswer = Omit<OwnPhone, "id">;

/** Whether pictures are being made: then everyone who can get in one is told. */
export const isSaving = (s: TrainingState): boolean => s.ready && canSave(s);
/** Whether they will be in a moment. */
export const isStarting = (s: TrainingState): boolean => !s.ready && canSave(s);
const canSave = (s: TrainingState) =>
  s.saving && !holdsBack(s) && s.control === "shown" && (s.trouble === null || s.trouble === "failing");
/** Whether a visitor's phone saves nothing now, while its switch can be on. */
const holdsBack = (s: TrainingState) => s.visitor && (!s.asks || s.closedTwice);

/**
 * The training pictures of this phone, for the camera page: the switch, how it goes, and what is seen. The code that
 * makes them is only loaded while it is on.
 */
export class Training {
  private state: TrainingState;
  private readonly listeners = new Set<() => void>();
  private session: TrainingSession | null = null;
  private forget: (() => void) | null = null;
  private late: ReturnType<typeof setTimeout> | undefined;
  private asking: ReturnType<typeof setInterval> | undefined;
  /** What the server had, without what this session has sent since. */
  private before: number | null = null;
  private noRoom = false;
  /** The last session throws away what waits, before another one starts. */
  private closing: Promise<void> = Promise.resolve();
  private scoring = { dartsWait: false, playing: false };
  private open = false;
  /** This device in the room, and whether the server has said to everyone that it saves pictures. */
  private me: string | null = null;
  private told = false;
  /** The page has a connection to the room, as far as it knows. */
  private connected = false;
  /** It stopped, and the room may not know yet: then what the server said before that isn't true any more. */
  private stopping = false;
  /** False from when the page is back in view until the server answers: this phone may have been gone for the room. */
  private awake = true;
  private slow: ReturnType<typeof setTimeout> | undefined;
  private key = savedKey()?.key;
  /** How the game stood when the server last said so: a log that starts later has to know that. */
  private game: ServerMessage | null = null;
  /** The page before this one ended without a goodbye: for one that starts later. */
  private lost: LostPage | null = null;
  /** Where this phone is, for one that starts later too. */
  private welcome: ServerMessage | null = null;
  private video: HTMLVideoElement | null = null;
  /** For a visitor's phone: the server knows that it is the camera in this room. */
  private isIn = false;
  private entering = false;
  private again: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly room: string,
    private readonly load: () => Promise<{
      trainingSession: (
        room: string,
        logging: (on: boolean) => void,
        video: () => HTMLVideoElement | null,
      ) => TrainingSession;
    }> = () => import("./trainingSession"),
    private readonly failed: (e: unknown) => void = reportError,
    private readonly empty: () => Promise<void> = emptyWaiting,
  ) {
    const { saving = false, link = false, visitor = false } = savedKey() ?? {};
    this.state = {
      known: savedKey() !== null,
      link,
      ...{ visitor, asks: false, room: false, ai: null, closedTwice: false },
      saving,
      ready: false,
      logs: savedKey()?.logs ?? null,
      logging: false,
      logsWaiting: 0,
      logUntil: null,
      allows: null,
      sent: null,
      waiting: 0,
      thrownAway: false,
      trouble: null,
      late: false,
      paused: false,
      control: "gone",
    };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): TrainingState => this.state;

  /** What the camera log is made of, for the log that goes to the server. */
  readonly log: LogEvents = {
    lostPage: (page) => {
      if (this.session) this.session.log.lostPage(page);
      else this.lost = page;
    },
    frame: (...a) => this.session?.log.frame(...a),
    who: (...a) => this.session?.log.who(...a),
    twenty: (...a) => this.session?.log.twenty(...a),
    saw: (...a) => this.session?.log.saw(...a),
    leftOut: (...a) => this.session?.log.leftOut(...a),
    told: (...a) => this.session?.log.told(...a),
    light: (...a) => this.session?.log.light(...a),
    sent: (...a) => this.session?.log.sent(...a),
    received: (m) => {
      if (m.type === "welcome") this.welcome = m;
      if (m.type === "state") this.game = m;
      this.session?.log.received(m);
    },
  };

  /** Someone says whether the camera log may go along. */
  answerLogs(logs: boolean): void {
    this.keep({ logs });
    this.update({ logs });
    this.allow();
  }

  /** The user of a phone with a link says whether what it sends may be trained on. Fails without an answer. */
  async mayTrain(allows: boolean): Promise<void> {
    const { askTraining } = await api();
    await askTraining({ key: savedKey()?.key ?? "" }, "PATCH", "/phone", { allows });
    this.update({ allows });
  }

  /** The page may close: what is still in memory is stored. */
  store(): void {
    this.session?.log.store();
  }

  async start(): Promise<void> {
    this.open = true;
    // It says off as soon as someone turns it off. A page that closes right then hasn't deleted what waited yet.
    if (!this.state.saving) void this.sweep();
    // A visitor's phone first has to hear that this server still asks them.
    const mayAsk = !this.state.visitor || this.state.asks;
    await Promise.all([this.begin(), mayAsk && this.count().catch(() => undefined)]);
  }

  /**
   * Somebody said yes on the camera page, or turned the switch on for the first time. `told`: what stood there. Fails when it
   * isn't on then.
   */
  async sayYes(told: Told): Promise<void> {
    const { turnOnAsVisitor } = await import("./link");
    await turnOnAsVisitor(this.room, this.me ?? "", told);
    this.isIn = true;
    // The code that makes them can take a while, and the answer is there.
    void this.changed();
  }

  closedTwice(closedTwice: boolean): void {
    if (closedTwice !== this.state.closedTwice) this.hold({ closedTwice });
  }

  /** What decides whether a visitor's phone saves now. The switch stays as it is. */
  private hold(next: Partial<Pick<TrainingState, "asks" | "room" | "ai" | "closedTwice">>): void {
    const held = holdsBack(this.state);
    this.update(next);
    if (!this.open || !this.state.visitor) return;
    if (holdsBack(this.state)) {
      if (!held) void this.end();
    } else if (held) void this.start();
    // It can have waited for this: the server only lets in a phone that is in the room.
    else if (!this.session) void this.begin();
  }

  /** The server has to see a visitor's phone as the camera in this room, before it takes anything. */
  private async enter(): Promise<boolean> {
    const mine = savedKey();
    if (this.isIn) return true;
    if (!mine || !this.me || this.entering) return false;
    this.entering = true;
    clearTimeout(this.again);
    const { TrainingError } = await api();
    try {
      const { enterRoom } = await import("./link");
      const { deletes } = await enterRoom(mine.key, this.room, this.me, mine.told);
      saveDeletes(deletes);
      this.isIn = true;
      this.update({ trouble: null });
      return true;
    } catch (e) {
      const { problem, wait } = e instanceof TrainingError ? e : new TrainingError("failed");
      const forToday = problem === "too-many" && (wait ?? 0) > MANY_S;
      if (problem === "refused") this.update({ trouble: "removed" });
      else if (problem === "full") this.update({ trouble: "no-room" });
      else if (forToday) this.update({ trouble: "enough" });
      // Another connection is another device in the room, and an answer can get lost.
      else this.again = setTimeout(() => void this.begin(), 1000 * (wait ?? ENTER_AGAIN_S));
      return false;
    } finally {
      this.entering = false;
    }
  }

  /** The page closes. What waits is sent the next time. */
  stop(): void {
    this.open = false;
    clearTimeout(this.again);
    clearInterval(this.asking);
    this.release();
    this.session?.outbox.stop();
  }

  async turn(on: boolean): Promise<void> {
    this.update({ saving: on });
    if (!on) {
      this.keep({ saving: false });
      // Also when the code that makes and sends them isn't there, or couldn't delete them.
      await Promise.all([this.end(), this.sweep()]);
      return;
    }
    // What is left from before goes first. Only then does this phone remember that it is on: a page that opens with it on
    // sends all it finds.
    this.waits();
    await this.closing;
    try {
      await this.empty();
    } catch (e) {
      return this.notLoaded(e);
    }
    if (!this.state.saving) return;
    this.keep({ saving: true });
    return this.begin();
  }

  /** Throws away what waits, after what the last session still does. */
  private sweep(): Promise<void> {
    return (this.closing = this.closing.then(this.empty).catch((e: unknown) => this.failed(e)));
  }

  private keep(next: { saving: boolean } | { logs: boolean }): void {
    const mine = savedKey();
    if (mine) saveKey({ ...mine, ...next });
  }

  /** Another tab changed what this phone keeps: this one follows. */
  async changed(): Promise<void> {
    const now = savedKey();
    const other = now?.key !== this.key;
    if (!other && (now?.logs ?? null) !== this.state.logs) {
      this.update({ logs: now?.logs ?? null });
      this.allow();
    }
    if (!other && now?.saving === this.state.saving) return;
    this.key = now?.key;
    if (other) this.before = null;
    this.update({
      ...{ known: now !== null, link: now?.link ?? false, visitor: now?.visitor ?? false },
      ...{ saving: now?.saving ?? false, logs: now?.logs ?? null },
      ...(other && { sent: null, logUntil: null, allows: null, trouble: null }),
    });
    await this.end();
    if (now) await this.start();
  }

  /** Nothing is made or sent any more, and what waits is deleted. */
  private async end(): Promise<void> {
    const { session } = this;
    this.session = null;
    this.forget?.();
    this.forget = null;
    this.waited();
    clearTimeout(this.late);
    clearInterval(this.asking);
    if (session) {
      this.before = this.state.sent;
      session.camera.discard();
      session.log.discard();
      this.closing = session.outbox.turnOff();
    }
    this.update({
      ready: false,
      waiting: 0,
      logsWaiting: 0,
      thrownAway: false,
      late: false,
      trouble: this.state.trouble === "removed" ? "removed" : null,
    });
    await this.closing;
  }

  /** How many the server has, also to name the right number in a question. Fails without a connection. */
  async count(): Promise<number> {
    const { askTraining, TrainingError } = await api();
    const mine = savedKey();
    if (!mine) throw new TrainingError("code");
    let phone: PhoneAnswer;
    try {
      phone = await askTraining<PhoneAnswer>({ key: mine.key }, "GET", "/phone");
    } catch (e) {
      if (e instanceof TrainingError && (e.problem === "code" || e.problem === "missing")) {
        await this.session?.outbox.out();
        this.update({ trouble: "removed" });
      }
      throw e;
    }
    this.hear(phone.deletes);
    this.before = phone.pictures - (this.session?.outbox.current().sent ?? 0);
    this.update({ logUntil: phone.lastLog, allows: phone.link ? phone.allows : null });
    this.noRoom = phone.storage !== "ok";
    if (this.noRoom) this.session?.outbox.full();
    this.follow();
    return phone.pictures;
  }

  /**
   * Those that wait, and those on the server. "no-answer" and "too-many": the server still has them, and for the second it
   * said so itself, because this phone asked too often.
   */
  async deleteAll(): Promise<"done" | "no-answer" | "too-many"> {
    this.session?.camera.discard();
    this.session?.log.discard();
    await this.session?.outbox.clear();
    try {
      const { askTraining } = await api();
      const { deletes } = await askTraining<PhoneAnswer>({ key: savedKey()?.key ?? "" }, "DELETE", "/phone/pictures");
      this.hear(deletes);
      await this.count().catch(() => undefined);
      return "done";
    } catch (e) {
      const { TrainingError } = await api();
      if (e instanceof TrainingError && e.problem === "too-many") return "too-many";
      // The answer can get lost after it was done.
      const pictures = await this.count().catch(() => null);
      return pictures === 0 && this.state.logUntil === null ? "done" : "no-answer";
    }
  }

  /** For the whole room: no camera scores, and people do it by hand. Fails without an answer, and during a game. */
  async testEvening(on: boolean, clientId: string | null): Promise<void> {
    const { askTraining } = await api();
    await askTraining({ key: savedKey()?.key ?? "" }, "POST", "/test-evening", { room: this.room, clientId, on });
  }

  /** There may be room again. */
  async tryAgain(): Promise<void> {
    await this.count().catch(() => undefined);
    if (!this.noRoom) this.session?.outbox.tryAgain();
  }

  connection(status: ConnectionStatus): void {
    const paused = status === "reconnecting";
    if (paused !== this.state.paused) this.update({ paused });
    this.connected = status === "open";
    if (!this.connected) this.tells(false);
    this.allow();
  }

  /** The page is back in view. Meanwhile the server can have taken this phone for gone, and then the TV says nothing. */
  woke(): void {
    this.awake = false;
    this.allow();
  }

  private tells(told: boolean): void {
    if (told === this.told) return;
    this.told = told;
    if (!told && this.stopping) {
      this.stopping = false;
      this.update({ ready: this.session !== null });
    }
    this.allow();
  }

  /** Nothing is made while nobody can turn it off. */
  control(control: TrainingState["control"]): void {
    this.update({ control });
    this.allow();
  }

  private allow(): void {
    const shown = this.state.control === "shown";
    const can = this.awake && this.state.ready && shown;
    // Until everyone is told it only follows the darts, and only while it hears of everything in the game.
    this.session?.camera.allow(can && this.told, can && this.connected);
    // Nobody can be seen in a log, so it doesn't have to wait until everyone is told.
    this.session?.log.allow(shown && this.state.logs === true);
  }

  look(look: Look, frame: CanvasImageSource | null, place: () => Score | null): void {
    this.session?.camera.look(look, frame, place);
  }

  /** With the camera that is on, or null. */
  watches(video: HTMLVideoElement | null): void {
    this.video = video;
  }

  event(e: DetectorEvent): void {
    this.session?.camera.event(e);
  }

  received(m: ServerMessage): void {
    if (m.type === "welcome") {
      // Another connection is another device, of which nobody was told anything.
      this.me = m.clientId;
      this.tells(false);
      // And between the two something can have happened in the game that this phone never heard of.
      this.session?.camera.allow(false);
      this.allow();
      const { room = false, ai = null } = m.asksPictures ?? {};
      this.hold({ asks: m.asksPictures !== undefined, room, ai });
    }
    if (m.type === "members") this.tells(m.members.some((d) => d.clientId === this.me && d.camera?.pictures === true));
    if (!this.awake && (m.type === "pong" || m.type === "welcome")) {
      this.awake = true;
      this.allow();
    }
    this.session?.camera.received(m);
  }

  /** The camera stopped: keep no picture, and end the log. */
  release(): void {
    this.session?.camera.release();
    this.session?.log.end();
  }

  online(): void {
    // Not when it stopped for another reason: a connection doesn't change that.
    if (this.state.trouble === "failing") this.session?.outbox.tryAgain();
  }

  /** Scoring goes first: see Outbox. */
  scores(now: { dartsWait: boolean; playing: boolean }): void {
    this.scoring = now;
    this.session?.outbox.scoring(now);
  }

  /** For its code, or for what has to go first. */
  private waits(): void {
    this.slow ??= setTimeout(() => {
      if (!this.session && this.state.trouble === null) this.update({ trouble: "not-loaded" });
    }, LOAD_MS);
  }
  private waited(): void {
    clearTimeout(this.slow);
    this.slow = undefined;
  }

  /** Nothing is made then, so nothing may say that it is. */
  private notLoaded(e: unknown): void {
    this.waited();
    this.failed(e);
    this.update({ trouble: "not-loaded" });
  }

  private async begin(): Promise<void> {
    const wanted = () => this.open && this.state.saving && !holdsBack(this.state);
    if (wanted() && !this.session) this.waits();
    await this.closing;
    if (!wanted()) return this.waited();
    if (this.state.visitor && !(await this.enter())) return this.waited();
    if (!wanted()) return this.waited();
    clearInterval(this.asking);
    this.asking = setInterval(() => void this.count().catch(() => undefined), ASK_EVERY_MS);
    if (!this.session) {
      let make;
      try {
        ({ trainingSession: make } = await this.load());
      } catch (e) {
        return this.notLoaded(e);
      }
      if (!wanted()) return;
      if (!this.session) {
        this.session = make(
          this.room,
          (logging) => this.update({ logging }),
          () => this.video,
        );
        this.forget = this.session.outbox.subscribe(() => this.follow());
        if (this.welcome) {
          this.session.log.received(this.welcome);
          this.session.camera.received(this.welcome);
        }
        if (this.game) this.session.log.received(this.game);
        if (this.lost) this.session.log.lostPage(this.lost);
        this.lost = null;
        if (this.noRoom) this.session.outbox.full();
        if (this.state.trouble === "removed") void this.session.outbox.out();
      }
    }
    this.update({ ready: !this.stopping });
    this.allow();
    this.session.outbox.scoring(this.scoring);
    this.session.outbox.start();
    this.follow();
  }

  private hear(deletes: number): void {
    saveDeletes(deletes);
    this.session?.outbox.heard(deletes);
  }

  private follow(): void {
    const { session, before } = this;
    if (!session) return this.update({ sent: before });
    const { sent, waiting, logsWaiting, logUntil, thrownAway, trouble, failingSince } = session.outbox.current();
    clearTimeout(this.late);
    const left = failingSince === null ? null : failingSince + LATE_MS - Date.now();
    if (left !== null && left > 0) this.late = setTimeout(() => this.follow(), left);
    this.update({
      ...{ waiting, logsWaiting, thrownAway, trouble, late: left !== null && left <= 0 },
      ...(logUntil !== null && { logUntil: Math.max(logUntil, this.state.logUntil ?? 0) }),
      sent: before === null ? null : before + sent,
    });
  }

  private update(next: Partial<TrainingState>): void {
    const was = isSaving(this.state);
    this.state = { ...this.state, ...next };
    if (was && !isSaving(this.state)) {
      // The room still thinks that it saves. Until that is over, its word can't count for what is made after this.
      if (this.told) {
        this.stopping = true;
        this.state.ready = false;
      }
      this.session?.camera.allow(false);
    }
    for (const listener of this.listeners) listener();
  }
}

/**
 * Also on a phone that isn't on, which is almost every phone. It loads and asks nothing then. But somebody can say yes, and a
 * new one at that moment would start the whole camera again.
 */
export function useTraining(room: string): Training {
  const [training] = useState(() => new Training(room.toUpperCase()));
  useEffect(() => {
    if (savedKey()) void training.start();
    const online = () => training.online();
    // `key` is null when everything was cleared at once.
    const stored = (e: StorageEvent) => {
      if (e.key === KEY || e.key === null) void training.changed();
    };
    const store = () => training.store();
    const seen = () => {
      store();
      if (document.visibilityState === "visible") training.woke();
    };
    window.addEventListener("online", online);
    window.addEventListener("pagehide", store);
    document.addEventListener("visibilitychange", seen);
    window.addEventListener("storage", stored);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("pagehide", store);
      document.removeEventListener("visibilitychange", seen);
      window.removeEventListener("storage", stored);
      training.stop();
    };
  }, [training]);
  return training;
}

export function useInRoom(training: Training, status: ConnectionStatus): void {
  useEffect(() => training.connection(status), [training, status]);
}

export function useScoringFirst(training: Training, dartsWait: boolean, game: GameState | null): void {
  const playing = game !== null && !game.finished;
  useEffect(() => training.scores({ dartsWait, playing }), [training, dartsWait, playing]);
}
