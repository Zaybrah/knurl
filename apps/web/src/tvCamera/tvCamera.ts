import type { VideoSignal } from "@knurl/protocol";

/** Without a picture on a screen for this long after the offer, it can't be reached or can't play it. */
export const CONNECT_MS = 15_000;
/** A screen says every 10 seconds that the picture is there. Without that it may be gone, and nobody told this phone. */
export const BELIEVE_MS = 25_000;
/** People stand in front of the board to pull out their darts. */
export const NO_BOARD_MS = 10_000;
/** Fewer looks than this a second, for this long: then the camera misses darts. */
export const SLOW = { looks: 3, forMs: 5000 };
/**
 * So many times in a row without a new picture of the camera, at 15 a second: then it isn't running, and that says
 * nothing about speed. Not in milliseconds: the model keeps a slow phone busy for longer than that.
 */
export const STILL = 7;
/** And then it is paused, for example during a phone call. */
export const PAUSED = 15;
/** So often it may drop out in one game before it waits for the next one. */
export const MAX_DROPS = 3;
/** The reason goes over the server and the pictures don't, so it gets a small start. */
const REASON_FIRST_MS = 250;

/** The connection to one screen. Only this part knows about WebRTC. */
export interface Link {
  /** The offer, with all of this phone's addresses in it. */
  offer(): Promise<string>;
  answered(sdp: string): Promise<void>;
  /** Whether pictures go out. The connection stays. */
  sending(on: boolean): void;
  /** How many pictures left this phone so far, null when the browser doesn't say. */
  sent(): Promise<number | null>;
  close(): void;
}

/** What goes on in the room and on this phone. */
export interface Situation {
  /** Someone turned it on, and this phone is the one for the TV. */
  on: boolean;
  /** Connected to the server, which knows that it is this phone: before that it passes nothing on. */
  connected: boolean;
  /** The screens in the room, the one that has been there longest first. */
  screens: readonly string[];
  /** The game that is going on. */
  game: string | null;
  /** The leg is won, and the next one hasn't started. */
  legOver: boolean;
  seesBoard: boolean;
  paused: boolean;
}

export type StopReason = Extract<VideoSignal, { kind: "stops" }>["reason"];
export type Problem = "unreachable" | "no-picture" | "unsupported" | "no-room";
export type TvState =
  | { is: "off" }
  /** On, but there is no game or no leg to show. */
  | { is: "waiting" }
  | { is: "no-screen" }
  | { is: "connecting" }
  | { is: "shown"; otherScreens: boolean }
  | { is: "dropped" }
  | { is: "given-up" }
  | { is: "stopped"; why: Exclude<StopReason, "leg-over"> }
  | { is: "failed"; why: Problem };

export interface TvCameraOptions {
  send(to: string, data: VideoSignal): void;
  /**
   * `up`: from now on pictures can leave this phone. `lost`: this connection dropped out.
   * `again`: the picture dropped out before in this game.
   */
  link(events: { up: () => void; lost: () => void }, again: boolean): Link;
  /** Whether pictures leave this phone now, whatever the screen says about it. */
  sends(on: boolean): void;
  changed(state: TvState): void;
  /** Why a try ended or the pictures stopped, in a few words, for who wants to know. Never an address. */
  note?(what: string): void;
  /** Gets what went wrong, for the log. Scoring never notices. */
  failed(step: string, e: unknown): void;
  newCall?: () => string;
  /** In place of SLOW.looks, for tests: how fast the model runs there depends on what else the computer does. */
  enoughLooks?: number | undefined;
}

interface Try {
  screen: string;
  call: string;
  link: Link;
  /** The two are connected, and pictures aren't held back. */
  up: boolean;
  active: boolean;
  /** The picture has been on the screen. */
  shown: boolean;
  /** When the screen last said that the picture is there, or when it could say so again. */
  saidAt: number;
  /** What the screen was told last: null while pictures go out. */
  stopped: StopReason | null;
  timers: Set<ReturnType<typeof setTimeout>>;
}

const newCall = () => Math.random().toString(36).slice(2, 12).padEnd(10, "0");

/**
 * Shows this phone's camera on one screen at a time: the one that has been in the room longest and can show it. It says
 * why the pictures stop before they do, or the screen would think that the connection is gone. Nothing in here can stop
 * the scoring: what goes wrong ends the video.
 */
export class TvCamera {
  private now: Situation = {
    ...{ on: false, connected: false, screens: [], game: null },
    ...{ legOver: false, seesBoard: false, paused: false },
  };
  private at: Try | null = null;
  private state: TvState = { is: "off" };
  /** In this game: the screens that can't show it, and why the last one couldn't. */
  private skipped = new Map<string, Problem>();
  private drops = 0;
  private slow = false;
  private noBoard = false;
  private noBoardTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the camera looked, in the last seconds. */
  private looks: number[] = [];
  private sendingSince: number | null = null;
  /** So many times in a row the camera had no new picture. */
  private same = 0;
  private out = false;

  constructor(private readonly o: TvCameraOptions) {}

  current(): TvState {
    return this.state;
  }

  update(next: Situation): void {
    this.safely("a change in the room", () => {
      const before = this.now;
      this.now = next;
      // A new game is a new chance for everything. A page that only lost its connection for a moment has no game then.
      if (next.game !== null && next.game !== before.game) this.startOver();
      if (next.on && !before.on) this.startOver();
      // The phone had no connection itself, so it doesn't know which screens it can reach, or what they said.
      if (next.connected && !before.connected) {
        for (const [screen, why] of this.skipped)
          if (why === "unreachable" || why === "no-picture") this.skipped.delete(screen);
        // It has another name in the room now, so the screen can't confirm this try any more.
        if (this.at && !this.at.shown) this.end();
      }
      if (next.seesBoard) {
        clearTimeout(this.noBoardTimer);
        this.noBoardTimer = undefined;
        this.noBoard = false;
      } else if (!this.noBoard && this.noBoardTimer === undefined) {
        this.noBoardTimer = setTimeout(() => {
          this.noBoard = true;
          this.safely("the board", () => this.settle());
        }, NO_BOARD_MS);
      }
      this.settle();
    });
  }

  /** The camera model looked at a picture. Too few of these and the video stops for this game. */
  looked(at = performance.now()): void {
    this.looks.push(at);
    this.checkSpeed(at);
  }

  /** Many times a second while there is a connection: whether the camera has a new picture since the last time. */
  camera(moves: boolean, at = performance.now()): void {
    const before = this.same;
    this.same = moves ? 0 : before + 1;
    // What it missed while it stood still doesn't count.
    if (moves && before >= STILL && this.sendingSince !== null) this.sendingSince = at;
    if (moves ? before >= PAUSED : this.same === PAUSED) this.safely("the camera's pictures", () => this.settle());
    this.checkSpeed(at);
  }

  /** Also when no look comes at all. */
  checkSpeed(at = performance.now()): void {
    if (this.same >= STILL) return;
    while (this.looks.length > 0 && at - this.looks[0]! > SLOW.forMs) this.looks.shift();
    if (this.slow || this.sendingSince === null || at - this.sendingSince < SLOW.forMs) return;
    if (this.looks.length >= (this.o.enoughLooks ?? SLOW.looks) * (SLOW.forMs / 1000)) return;
    this.slow = true;
    this.safely("stopping", () => this.settle());
  }

  /** From a screen in the room. */
  received(from: string, data: VideoSignal): void {
    const at = this.at;
    // An answer to an earlier try, or from a screen that isn't shown any more.
    if (!at || at.screen !== from || at.call !== data.call) return;
    this.safely("a message of the screen", () => {
      if (data.kind === "answer") at.link.answered(data.sdp).catch((e: unknown) => this.broke(at, "the answer", e));
      else if (data.kind === "cant") this.skip(at, data.reason);
      else if (data.kind === "shows" && data.on) {
        if (!at.shown) this.o.note?.("on the screen");
        at.shown = true;
        this.believe(at);
        this.settle();
      } else if (data.kind === "shows" && at.stopped === null) this.dropped(at, "the screen has no new picture");
    });
  }

  /** Someone pressed "Try again": from the first screen. */
  tryAgain(): void {
    this.safely("trying again", () => {
      this.startOver();
      this.settle();
    });
  }

  close(): void {
    clearTimeout(this.noBoardTimer);
    this.now = { ...this.now, on: false };
    this.end();
  }

  private startOver(): void {
    this.skipped.clear();
    this.drops = 0;
    this.slow = false;
  }

  /** What should be so now, from everything that is known. */
  private settle(): void {
    const { on, connected, screens, game, legOver, paused } = this.now;
    if (!on) {
      this.end();
      return this.tell({ is: "off" });
    }
    if (this.at && !screens.includes(this.at.screen)) {
      // While this phone isn't connected it can't know who is there, and the video doesn't go over the server.
      if (connected) this.end();
    }
    const reason: StopReason | null = this.slow
      ? "slow"
      : game === null || legOver
        ? "leg-over"
        : paused || this.same >= PAUSED
          ? "paused"
          : this.noBoard
            ? "no-board"
            : null;
    if (this.at) this.stopOrGoOn(this.at, reason);
    if (game === null) return this.tell({ is: "waiting" });
    if (reason === "slow") return this.tell({ is: "stopped", why: "slow" });
    if (this.drops >= MAX_DROPS) return this.tell({ is: "given-up" });
    if (reason === "leg-over") return this.tell({ is: "waiting" });
    if (reason !== null) return this.tell({ is: "stopped", why: reason });
    if (!this.at) {
      if (!connected) return this.tell({ is: "connecting" });
      if (screens.length === 0) return this.tell({ is: "no-screen" });
      const screen = screens.find((s) => !this.skipped.has(s));
      if (screen === undefined) return this.tell({ is: "failed", why: [...this.skipped.values()].at(-1)! });
      this.connect(screen);
    }
    const at = this.at;
    if (at)
      this.tell(
        at.shown
          ? { is: "shown", otherScreens: screens.length > 1 }
          : { is: this.drops > 0 ? "dropped" : "connecting" },
      );
  }

  private connect(screen: string): void {
    const call = (this.o.newCall ?? newCall)();
    const at: Try = {
      ...{ screen, call, up: false, active: true, shown: false, saidAt: 0, stopped: null, timers: new Set() },
      link: this.o.link(
        {
          up: () => {
            at.up = true;
            this.report();
          },
          lost: () => this.safely("a lost connection", () => this.dropped(at, "the connection was lost")),
        },
        this.drops > 0,
      ),
    };
    this.at = at;
    this.sendingSince = performance.now();
    this.expectPicture(at);
    at.link.offer().then(
      (sdp) => this.at === at && this.safely("the offer", () => this.o.send(screen, { kind: "offer", call, sdp })),
      (e: unknown) => this.broke(at, "the offer", e),
    );
  }

  private expectPicture(at: Try): void {
    this.later(at, CONNECT_MS, () => {
      if (!at.shown && at.stopped === null) this.skip(at, at.up ? "no-picture" : "unreachable");
    });
  }

  private stopOrGoOn(at: Try, reason: StopReason | null): void {
    if (reason === at.stopped) return;
    const { screen, call } = at;
    const wasStopped = at.stopped !== null;
    at.stopped = reason;
    this.o.note?.(reason === null ? "goes on" : `stops: ${reason}`);
    if (reason === null) {
      this.o.send(screen, { kind: "resumes", call });
      this.pass(at, true);
      this.sendingSince = performance.now();
      if (at.shown) this.believe(at);
      else this.expectPicture(at);
      return;
    }
    this.o.send(screen, { kind: "stops", call, reason });
    this.sendingSince = null;
    if (wasStopped) return;
    this.later(at, REASON_FIRST_MS, () => {
      if (at.stopped === "slow") this.end();
      else if (at.stopped !== null) this.pass(at, false);
    });
  }

  private pass(at: Try, on: boolean): void {
    at.link.sending(on);
    at.active = on;
    this.report();
  }

  /** Not by what the screen says: any device in the room can join as one, and take the video without a word. */
  private report(): void {
    const out = this.at !== null && this.at.up && this.at.active;
    if (out === this.out) return;
    this.out = out;
    this.o.sends(out);
  }

  private believe(at: Try): void {
    const now = (at.saidAt = performance.now());
    this.later(
      at,
      BELIEVE_MS,
      () => at.saidAt === now && at.stopped === null && this.dropped(at, "the screen no longer says that it is there"),
    );
  }

  /** This screen can't show it: the next one gets a try. */
  private skip(at: Try, why: Problem): void {
    if (this.at !== at) return;
    this.o.note?.(`not on this screen: ${why}`);
    this.skipped.set(at.screen, why);
    this.end();
    this.settle();
  }

  private dropped(at: Try, why: string): void {
    if (this.at !== at) return;
    this.o.note?.(`gone: ${why}`);
    // They never found each other: that isn't dropping out.
    if (!at.shown && !at.up) return this.skip(at, "unreachable");
    this.drops++;
    this.end();
    this.settle();
  }

  private broke(at: Try, step: string, e: unknown): void {
    if (this.at !== at) return;
    this.o.failed(step, e);
    this.safely(step, () => this.skip(at, "unreachable"));
  }

  private end(): void {
    const { at } = this;
    this.at = null;
    this.sendingSince = null;
    // Nobody looks at the camera's pictures without a connection.
    this.same = 0;
    if (!at) return;
    for (const timer of at.timers) clearTimeout(timer);
    at.link.close();
    this.report();
  }

  private later(at: Try, ms: number, work: () => unknown): void {
    const timer = setTimeout(() => {
      at.timers.delete(timer);
      if (this.at === at) this.safely("waiting", work);
    }, ms);
    at.timers.add(timer);
  }

  private tell(state: TvState): void {
    if (JSON.stringify(state) === JSON.stringify(this.state)) return;
    this.state = state;
    this.o.changed(state);
  }

  private safely(step: string, work: () => unknown): void {
    try {
      work();
    } catch (e) {
      this.o.failed(step, e);
      try {
        this.end();
      } catch {
        // It was broken already.
      }
      if (this.now.on && this.now.game !== null) {
        this.drops = MAX_DROPS;
        this.state = { is: "given-up" };
        this.o.changed(this.state);
      }
    }
  }
}
