import type { ServerMessage } from "@knurl/protocol";
import type { DetectorEvent } from "@knurl/protocol/detector";
import type { GameState } from "@knurl/rules";
import { useEffect, useState } from "react";
import { reportError } from "../errors";
import type { Look, Score } from "./chooser";
import type { Trouble } from "./outbox";
import { emptyWaiting, KEY, saveDeletes, savedKey, saveKey } from "./phone";
import type { TrainingSession } from "./trainingSession";
import type { RoomConnection } from "../useRoom";

/** Only a phone with a key asks anything, so no other one loads this. */
const api = () => import("./trainingApi");

/** Sending has failed for this long before the sign says so. */
const LATE_MS = 5 * 60_000;
/** On slow Wi-Fi nothing is sent during a game, and then nothing else would tell that the phone was removed. */
const ASK_EVERY_MS = 60_000;

export interface TrainingState {
  /** False once it was turned off at /training in another tab: then there is no switch any more. */
  known: boolean;
  /** Turned on with a link, by someone who has a page of his own for this phone. */
  link: boolean;
  /** The switch. */
  saving: boolean;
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

interface PhoneAnswer {
  pictures: number;
  deletes: number;
  storage: "ok" | "full" | "disk-full";
}

/** Whether pictures are being made: then everyone who can get in one is told. */
export const isSaving = (s: TrainingState): boolean =>
  s.saving && s.control === "shown" && (s.trouble === null || s.trouble === "failing");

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
  private told = false;
  private key = savedKey()?.key;

  constructor(
    private readonly room: string,
    private readonly load: () => Promise<{ trainingSession: (room: string) => TrainingSession }> = () =>
      import("./trainingSession"),
    private readonly failed: (e: unknown) => void = reportError,
    private readonly empty: () => Promise<void> = emptyWaiting,
  ) {
    const { saving = false, link = false } = savedKey() ?? {};
    this.state = {
      known: true,
      link,
      saving,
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

  async start(): Promise<void> {
    this.open = true;
    // It says off as soon as someone turns it off. A page that closes right then hasn't deleted what waited yet.
    if (!this.state.saving) void this.sweep();
    await Promise.all([this.begin(), this.count().catch(() => undefined)]);
  }

  /** The page closes. What waits is sent the next time. */
  stop(): void {
    this.open = false;
    clearInterval(this.asking);
    this.session?.outbox.stop();
    this.release();
  }

  async turn(on: boolean): Promise<void> {
    this.update({ saving: on });
    if (!on) {
      this.keep(false);
      // Also when the code that makes and sends them isn't there, or couldn't delete them.
      await Promise.all([this.end(), this.sweep()]);
      return;
    }
    // What is left from before goes first. Only then does this phone remember that it is on: a page that opens with it on
    // sends all it finds.
    await this.closing;
    try {
      await this.empty();
    } catch (e) {
      this.failed(e);
      return this.update({ trouble: "not-loaded" });
    }
    if (!this.state.saving) return;
    this.keep(true);
    return this.begin();
  }

  /** Throws away what waits, after what the last session still does. */
  private sweep(): Promise<void> {
    return (this.closing = this.closing.then(this.empty).catch((e: unknown) => this.failed(e)));
  }

  private keep(saving: boolean): void {
    const mine = savedKey();
    if (mine) saveKey({ ...mine, saving });
  }

  /** Another tab changed what this phone keeps: this one follows. */
  async changed(): Promise<void> {
    const now = savedKey();
    const other = now?.key !== this.key;
    if (!other && now?.saving === this.state.saving) return;
    this.key = now?.key;
    if (other) this.before = null;
    this.update({
      known: now !== null,
      link: now?.link ?? false,
      saving: now?.saving ?? false,
      ...(other && { sent: null, trouble: null }),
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
    clearTimeout(this.late);
    clearInterval(this.asking);
    if (session) {
      this.before = this.state.sent;
      session.camera.discard();
      this.closing = session.outbox.turnOff();
    }
    this.update({
      waiting: 0,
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
    this.noRoom = phone.storage !== "ok";
    if (this.noRoom) this.session?.outbox.full();
    this.follow();
    return phone.pictures;
  }

  /** Those that wait, and those on the server. False when the server still has them. */
  async deleteAll(): Promise<boolean> {
    this.session?.camera.discard();
    await this.session?.outbox.clear();
    try {
      const { askTraining } = await api();
      const { deletes } = await askTraining<PhoneAnswer>({ key: savedKey()?.key ?? "" }, "DELETE", "/phone/pictures");
      this.hear(deletes);
      await this.count().catch(() => undefined);
      return true;
    } catch {
      // The answer can get lost after it was done.
      return (await this.count().catch(() => null)) === 0;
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

  /** `told`: the TV says that this phone saves pictures. None are made before that. `paused`: the connection is lost. */
  inRoom({ told, paused }: { told: boolean; paused: boolean }): void {
    this.told = told;
    if (paused !== this.state.paused) this.update({ paused });
    this.allow();
  }

  /** Nothing is made while nobody can turn it off. */
  control(control: TrainingState["control"]): void {
    this.update({ control });
    this.allow();
  }

  private allow(): void {
    this.session?.camera.allow(this.told && this.state.control === "shown");
  }

  look(look: Look, frame: CanvasImageSource | null, place: () => Score | null): void {
    this.session?.camera.look(look, frame, place);
  }

  event(e: DetectorEvent): void {
    this.session?.camera.event(e);
  }

  received(m: ServerMessage): void {
    this.session?.camera.received(m);
  }

  /** The camera stopped: keep no picture. */
  release(): void {
    this.session?.camera.release();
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

  private async begin(): Promise<void> {
    await this.closing;
    const wanted = () => this.open && this.state.saving;
    if (!wanted()) return;
    clearInterval(this.asking);
    this.asking = setInterval(() => void this.count().catch(() => undefined), ASK_EVERY_MS);
    if (!this.session) {
      let make;
      try {
        ({ trainingSession: make } = await this.load());
      } catch (e) {
        // Nothing is made then, so nothing may say that it is.
        this.failed(e);
        return this.update({ trouble: "not-loaded" });
      }
      if (!wanted()) return;
      if (!this.session) {
        this.session = make(this.room);
        this.forget = this.session.outbox.subscribe(() => this.follow());
        if (this.noRoom) this.session.outbox.full();
        if (this.state.trouble === "removed") void this.session.outbox.out();
      }
    }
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
    const { sent, waiting, thrownAway, trouble, failingSince } = session.outbox.current();
    clearTimeout(this.late);
    const left = failingSince === null ? null : failingSince + LATE_MS - Date.now();
    if (left !== null && left > 0) this.late = setTimeout(() => this.follow(), left);
    this.update({
      ...{ waiting, thrownAway, trouble, late: left !== null && left <= 0 },
      sent: before === null ? null : before + sent,
    });
  }

  private update(next: Partial<TrainingState>): void {
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener();
  }
}

/** Null on a phone that wasn't turned on at /training, which is almost every phone. */
export function useTraining(room: string): Training | null {
  const [training] = useState(() => (savedKey() ? new Training(room.toUpperCase()) : null));
  useEffect(() => {
    if (!training) return;
    void training.start();
    const online = () => training.online();
    // `key` is null when everything was cleared at once.
    const stored = (e: StorageEvent) => {
      if (e.key === KEY || e.key === null) void training.changed();
    };
    window.addEventListener("online", online);
    window.addEventListener("storage", stored);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("storage", stored);
      training.stop();
    };
  }, [training]);
  return training;
}

export function useInRoom(training: Training | null, room: RoomConnection): void {
  const me = room.members.find((m) => m.clientId === room.clientId);
  // What the server sends to everyone, so the TV has it too.
  const told = room.status === "open" && me?.camera?.pictures === true;
  const paused = room.status === "reconnecting";
  useEffect(() => training?.inRoom({ told, paused }), [training, told, paused]);
}

export function useScoringFirst(training: Training | null, dartsWait: boolean, game: GameState | null): void {
  const playing = game !== null && !game.finished;
  useEffect(() => training?.scores({ dartsWait, playing }), [training, dartsWait, playing]);
}
