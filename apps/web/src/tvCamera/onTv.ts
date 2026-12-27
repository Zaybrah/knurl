import type { DetectionResult } from "@knurl/detector-onnx";
import type { ClientMessageInput, ServerMessage } from "@knurl/protocol";
import type { DetectorStatus } from "@knurl/protocol/detector";
import { askCamera, cameraGives, sizeAtMost, sizeNow } from "../cameraSize";
import { reportError } from "../errors";
import { boardSquare } from "../training/square";
import { Measuring } from "./measure";
import { countPictures, type PictureCount } from "./pictureCount";
import { SteadySquare } from "./steadySquare";
import { TvCamera, type Link, type Situation, type TvState } from "./tvCamera";
import { videoLink } from "./videoLink";

/** The double ring's part of the picture: the numbers around it are in view too. */
const RING_ON_TV = 0.75;
const SIDE = 720;
const PICTURES_PER_SECOND = 15;
/** Until the page is closed, also over a reload. The next evening, or in another room, it is off again. */
const KEY = "knurl.onTv";
/** A browser can bring back a closed page with all it had. After this long it isn't the same visit any more. */
const FORGET_MS = 2 * 60_000;
/** The result of ?measure, while it tries something for which a phone can load the page again. */
const MEASURED_KEY = "knurl.measured";
const SAVE_MS = 10_000;
/** `me`: the last name of this page in the room, which can still be in the list for a moment. */
interface Saved {
  room: string;
  me: string;
  at: number;
}

export interface OnTvState {
  /** Whether this server does this. */
  available: boolean;
  /** The switch. */
  on: boolean;
  /** Whether this phone tells the room that its camera is for the TV. */
  says: boolean;
  /** Whether pictures leave this phone now. */
  sends: boolean;
  /** It was on, and someone turned it on at another phone. */
  taken: boolean;
  tv: TvState;
}

/** Only some browsers say. */
const battery = async () =>
  (await (navigator as { getBattery?: () => Promise<{ charging: boolean; level: number }> }).getBattery?.()) ?? null;

function inTab(key: string, value: string | null): void {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    // Private mode: it lasts until the page is closed or loaded again.
  }
}

function saved(room: string): Saved | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Saved | null;
    return s?.room === room && Date.now() - s.at < FORGET_MS ? s : null;
  } catch {
    return null;
  }
}

/**
 * This phone's camera on the TV: the switch, the square around the board and what goes on in the room. It comes after the
 * scoring, and keeps its own errors.
 */
export class OnTv {
  private state: OnTvState;
  private readonly listeners = new Set<() => void>();
  private readonly square = new SteadySquare();
  private readonly tv: TvCamera;
  /** For the page with ?measure. */
  readonly measuring = new Measuring({
    turn: (on) => this.turn(on),
    video: () => {
      const { tv } = this.state;
      return tv.is === "shown" ? "shown" : tv.is === "stopped" && tv.why === "slow" ? "slow" : "other";
    },
    // Not the object itself: it changes along.
    battery: () => battery().then((b) => b && { charging: b.charging, level: b.level }),
    isHidden: () => document.visibilityState !== "visible",
    sent: async () => {
      const { now } = this;
      const pictures = this.state.sends && now ? await now.sent() : null;
      return pictures === null ? null : { of: now, pictures };
    },
    model: () => this.model,
    camera: () => ({ now: sizeNow(this.video), most: sizeAtMost(this.video), gives: cameraGives(this.video) }),
    ask: (large) => askCamera(this.video, large),
    keep: (result) => inTab(MEASURED_KEY, result),
    kept: () => {
      try {
        return sessionStorage.getItem(MEASURED_KEY);
      } catch {
        return null;
      }
    },
    browser: navigator.userAgent,
  });
  private send: (m: ClientMessageInput) => void = () => undefined;
  private situation: Situation = {
    ...{ on: false, connected: false, screens: [], game: null },
    ...{ legOver: false, seesBoard: false, paused: false },
  };
  private game: string | null = null;
  private counts = false;
  private me = "";
  /** The room has said that it is this phone. Until then the server passes nothing on. */
  private known = false;
  /** It was this phone before, also under another name in the room: then another camera has taken its place. */
  private was: boolean;
  /** Every name this page has had here. The server keeps the last one for a while after a lost connection. */
  private readonly mine = new Set<string>();
  private savedAt = 0;
  /** After it joined, this phone first has to hear which camera is for the TV now. */
  private heard = false;
  private open = false;
  private video: HTMLVideoElement | null = null;
  private count: PictureCount | null = null;
  private frame = "";
  /** What runs the camera model. */
  private model: string | null = null;
  /** The last connection to a screen. */
  private now: Link | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private drawing: ReturnType<typeof setInterval> | undefined;
  /** Draws a picture for the TV now, while there is a connection. */
  private show: (() => void) | null = null;
  /** Where the camera was at the last picture. */
  private time = -1;

  constructor(private readonly room: string) {
    const before = saved(room);
    const on = before !== null;
    this.state = { available: false, on, says: false, sends: false, taken: false, tv: { is: "off" } };
    this.was = on;
    if (before) this.mine.add(before.me);
    this.tv = new TvCamera({
      send: (to, data) => this.send({ type: "video.signal", to, data }),
      link: (events, again) => this.link(events, again),
      sends: (sends) => this.set({ sends }),
      changed: (tv) => this.set({ tv }),
      note: (what) => this.measuring.note(what),
      failed: (step, e) => this.failed(step, e),
      // Set in the page before it loads. No address or setting does that.
      enoughLooks: (globalThis as { knurlEnoughLooks?: number }).knurlEnoughLooks,
    });
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): OnTvState => this.state;

  /** `send`: null while there is no connection to the room. */
  connected(send: ((m: ClientMessageInput) => void) | null): void {
    if (send) this.send = send;
    this.open = send !== null;
    this.update({});
  }

  /** `counts`: the camera model scores on this phone. */
  camera(counts: boolean, status: DetectorStatus | "unavailable"): void {
    this.counts = counts;
    this.update({ paused: status === "paused" || status === "error" || status === "unavailable" });
  }

  turn(on: boolean): void {
    this.known = this.was = false;
    this.set({ on, taken: false });
    this.save();
    this.update({});
  }

  readonly tryAgain = (): void => this.tv.tryAgain();

  received(m: ServerMessage): void {
    try {
      this.heardOf(m);
    } catch (e) {
      // The page still has to handle this message: it can be a new score.
      this.failed("a message of the server", e);
    }
  }

  private heardOf(m: ServerMessage): void {
    if (m.type === "welcome") {
      this.me = m.clientId;
      this.mine.add(m.clientId);
      this.save();
      this.known = this.heard = false;
      this.set({ available: m.video === true });
      this.update({});
    } else if (m.type === "members") {
      const shows = m.members.find((o) => o.camera?.video)?.clientId;
      this.heard = true;
      if (shows === this.me) this.known = this.was = true;
      else if (shows !== undefined && !this.mine.has(shows) && this.was && this.state.on) {
        this.turn(false);
        this.set({ taken: true });
      }
      // Never to the other home. The server doesn't pass it on either.
      const board = m.members.find((o) => o.clientId === this.me)?.board;
      const screens = m.members.filter((o) => o.role === "scoreboard" && o.board === board);
      this.update({ screens: screens.map((o) => o.clientId) });
    } else if (m.type === "state") {
      this.game = m.game && !m.game.summary.finished ? m.game.id : null;
      this.update({ legOver: m.game !== null && m.game.summary.legWinner !== null });
    } else if (m.type === "video.signal") this.tv.received(m.from, m.data);
  }

  /** The model looked at this picture of the camera. */
  look({ boardFound, calibration, frame, backend, totalMs }: DetectionResult, video: HTMLVideoElement): void {
    try {
      const at = performance.now();
      this.tv.looked(at);
      if (this.state.on && Date.now() - this.savedAt > SAVE_MS) this.save();
      this.measuring.looked(at, totalMs);
      this.model = backend;
      if (video !== this.video) {
        this.count?.stop();
        this.count = countPictures(video);
        this.video = video;
      }
      const shape = `${frame.width} ${frame.height}`;
      if (shape !== this.frame) this.square.forget();
      this.frame = shape;
      const square = boardFound ? boardSquare(calibration, frame, RING_ON_TV) : null;
      if (square) this.square.seen(square, at);
      if (boardFound !== this.situation.seesBoard || this.situation.game !== this.shownGame())
        this.update({ seesBoard: boardFound });
      if (!this.goesOn()) this.show?.();
    } catch (e) {
      this.failed("a look at the board", e);
    }
  }

  close(): void {
    this.measuring.stop();
    this.tv.close();
    this.count?.stop();
    clearInterval(this.drawing);
  }

  /** Whether the page goes on while the model looks. If not, a timer only gets a turn now and then between two looks. */
  private goesOn(): boolean {
    return this.model === "webgpu";
  }

  /** Without a square there is nothing to show yet. */
  private shownGame(): string | null {
    return this.square.current() ? this.game : null;
  }

  private update(next: Partial<Situation>): void {
    const on = this.state.on && this.state.available && this.counts;
    const says = on && this.heard;
    if (says !== this.state.says) this.set({ says });
    this.situation = { ...this.situation, ...next, on, connected: this.open && this.known, game: this.shownGame() };
    this.tv.update(this.situation);
  }

  private link(events: { up: () => void; lost: () => void }, again: boolean): Link {
    this.canvas ??= Object.assign(document.createElement("canvas"), { width: SIDE, height: SIDE });
    const context = this.canvas.getContext("2d", { alpha: false })!;
    // Only the pictures that are asked for. With a number a second the browser keeps time itself, with a clock that also
    // stands still during a look, and then it leaves some out. Firefox can't be asked.
    const canAsk = "requestFrame" in (globalThis.CanvasCaptureMediaStreamTrack?.prototype ?? {});
    const stream = this.canvas.captureStream(canAsk ? 0 : PICTURES_PER_SECOND);
    const track = stream.getVideoTracks()[0]!;
    // Sharp from the start. Without it a browser begins with a picture of 240 wide, and takes up to a minute to grow.
    // But then it leaves out pictures on a weak connection instead of making them smaller, and the TV takes a long gap
    // for a lost picture. So only until that happens.
    if (!again) track.contentHint = "detail";
    const link = videoLink(stream, events);
    let passes = true;
    this.time = -1;
    const orLost = (work: () => void) => () => {
      try {
        work();
      } catch (e) {
        clearInterval(this.drawing);
        this.failed("drawing the picture", e);
        events.lost();
      }
    };
    const show = orLost(() => {
      if (passes && !this.muted() && this.draw(context) && canAsk)
        (track as CanvasCaptureMediaStreamTrack).requestFrame();
    });
    const next = orLost(() => {
      const moves = this.cameraMoves();
      if (moves && this.goesOn()) show();
      this.tv.camera(moves);
    });
    this.show = show;
    clearInterval(this.drawing);
    // Also while the pictures are held back: it has to see when the camera goes on.
    this.drawing = setInterval(next, 1000 / PICTURES_PER_SECOND);
    this.now = link;
    return {
      ...link,
      sending: (on) => {
        passes = on;
        link.sending(on);
      },
      close: () => {
        clearInterval(this.drawing);
        this.show = null;
        // Or it goes on costing time without a connection.
        track.stop();
        link.close();
      },
    };
  }

  /** During a phone call the last picture stays or it turns black, and it would look live on the TV. */
  private muted(): boolean {
    return !!(this.video?.srcObject as MediaStream | null)?.getVideoTracks().some((track) => track.muted);
  }

  private cameraMoves(): boolean {
    const { video } = this;
    if (!video?.videoWidth) return false;
    // The clock of some browsers runs on while the picture stands still.
    const time = this.count?.now() ?? video.currentTime;
    if (time === this.time) return false;
    this.time = time;
    return !this.muted();
  }

  /** The square goes on a canvas that nobody sees, and only that is sent: the rest of the room never leaves the phone. */
  private draw(context: CanvasRenderingContext2D): boolean {
    const square = this.square.current();
    if (!square) return false;
    const { x, y, size } = square;
    context.drawImage(this.video!, x, y, size, size, 0, 0, SIDE, SIDE);
    return true;
  }

  private save(): void {
    this.savedAt = Date.now();
    const s: Saved = { room: this.room, me: this.me, at: this.savedAt };
    inTab(KEY, this.state.on ? JSON.stringify(s) : null);
  }

  /** Only which step and what kind of error: a browser can put an address from this home in its message. */
  private failed(step: string, e: unknown): void {
    reportError(new Error(`Camera on the TV: ${step} failed (${e instanceof Error ? e.name : typeof e})`));
  }

  private set(next: Partial<OnTvState>): void {
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener();
  }
}
