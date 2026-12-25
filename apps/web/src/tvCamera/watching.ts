import type { VideoSignal } from "@knurl/protocol";
import type { StopReason } from "./tvCamera";

/** After the phone's offer. Then the two can't reach each other, or this browser can't play it. */
export const NO_PICTURE_MS = 15_000;
/** A new picture comes 15 times a second. */
export const FROZEN_MS = 2000;
/** So long the picture has to be good before it comes back. */
export const GOOD_MS = 2000;
/** The phone stops believing it when it doesn't hear it for a while: one message can get lost. */
export const REPEAT_MS = 10_000;
/** So often it may be lost in one game. After that it stays away until the next one. */
export const MAX_LOST = 3;
/** How long each text stays in the place of the picture. */
const TEXT_MS = {
  ...{ unreachable: 20_000, "no-picture": 20_000, lost: 15_000 },
  ...{ slow: 10_000, "no-board": 60_000, paused: 60_000 },
};

/** What stands in the window: the picture, a text in its place, or nothing. Never a black or an old picture. */
export type Window = { is: "nothing" } | { is: "picture" } | { is: "text"; why: keyof typeof TEXT_MS };

/** The connection to the phone. Only this part knows about WebRTC. */
export interface Receiver {
  answer(offer: string): Promise<string>;
  /** Whether the two have reached each other, also when that is over. */
  connected(): boolean;
  /** How many pictures were shown: the video's own clock runs on while the picture is frozen. */
  pictures(): number;
  close(): void;
}

export interface WatchingOptions {
  send(to: string, data: VideoSignal): void;
  /** Null when this browser can't show live video. */
  receiver: (() => Receiver) | null;
  changed(window: Window): void;
  /** Why the window comes or goes, in a few words, for who wants to know. Never an address. */
  note?(what: string): void;
  failed(step: string, e: unknown): void;
}

interface Call {
  from: string;
  call: string;
  receiver: Receiver;
  /** A picture has been in the window. */
  shown: boolean;
  /** When the phone last heard that the picture is there; null when it isn't. */
  saidAt: number | null;
  stopped: StopReason | null;
  since: number;
  pictures: number;
  pictureAt: number;
  /** Since when new pictures have been coming without a break. */
  goodSince: number | null;
}

/** The phone's camera in a window beside the score. The score never waits for it, and nothing in here can break the TV. */
export class Watching {
  private at: Call | null = null;
  private window: Window = { is: "nothing" };
  private textUntil = 0;
  private game: string | null = null;
  private lost = 0;
  private hasRoom = true;

  constructor(private readonly o: WatchingOptions) {}

  current(): Window {
    return this.window;
  }

  /** `phone`: the one that is for the TV now. `hasRoom`: whether this game leaves a place for the window. */
  update({ game, phone, hasRoom }: { game: string | null; phone: string | null; hasRoom: boolean }): void {
    this.safely("a change in the room", () => {
      if (game !== null && game !== this.game) this.lost = 0;
      // The picture goes on in a new game. A text was about the one before.
      if (game === null || (game !== this.game && this.window.is === "text"))
        this.show({ is: "nothing" }, game === null ? "no game on this screen" : "a new game");
      this.game = game;
      this.hasRoom = hasRoom;
      // Someone turned it off, or it's another phone: that phone calls by itself.
      if (this.at && this.at.from !== phone) this.end("this phone is no longer for the TV");
      if (this.at && !hasRoom) {
        this.say(this.at, { kind: "cant", reason: "no-room" });
        this.end("no room in this game");
      }
    });
  }

  received(from: string, data: VideoSignal): void {
    this.safely("a message of the phone", () => {
      if (data.kind === "offer") return this.called(from, data.call, data.sdp);
      const { at } = this;
      if (!at || at.from !== from || at.call !== data.call) return;
      if (data.kind === "stops") {
        at.stopped = data.reason;
        at.goodSince = null;
        this.show(
          data.reason === "leg-over" ? { is: "nothing" } : { is: "text", why: data.reason },
          `the phone stops: ${data.reason}`,
        );
      } else if (data.kind === "resumes") {
        at.stopped = null;
        at.pictureAt = performance.now();
      }
    });
  }

  /** A few times a second. */
  look(): void {
    this.safely("the picture", () => {
      const now = performance.now();
      if (this.window.is === "text" && now >= this.textUntil)
        this.show({ is: "nothing" }, "the text was there long enough");
      const { at } = this;
      if (!at || at.stopped !== null) return;
      const pictures = at.receiver.pictures();
      const isNew = pictures > at.pictures;
      at.pictures = pictures;
      if (isNew) {
        if (now - at.pictureAt >= FROZEN_MS) at.goodSince = null;
        at.pictureAt = now;
        at.goodSince ??= now;
        // The first one shows at once. After a break it first has to prove itself, also over a new connection.
        if ((!at.shown && this.window.is !== "text") || now - at.goodSince >= GOOD_MS) this.shows(at);
      } else if (!at.shown && now - at.since >= NO_PICTURE_MS) {
        const why = at.receiver.connected() ? "no-picture" : "unreachable";
        this.end("no picture came");
        this.show({ is: "text", why }, "no picture came");
      } else if (at.shown && at.saidAt !== null && now - at.pictureAt >= FROZEN_MS) this.lose(at);
    });
  }

  close(): void {
    this.end("the page closes");
  }

  private called(from: string, call: string, offer: string): void {
    this.end("the phone calls again");
    const { receiver } = this.o;
    const no = (reason: "unsupported" | "no-room") => this.o.send(from, { kind: "cant", call, reason });
    if (!receiver) return no("unsupported");
    if (!this.hasRoom) return no("no-room");
    const now = performance.now();
    const at: Call = {
      ...{ from, call, receiver: receiver(), shown: false, saidAt: null, stopped: null },
      ...{ since: now, pictures: 0, pictureAt: now, goodSince: null },
    };
    this.at = at;
    at.receiver.answer(offer).then(
      (sdp) => this.at === at && this.say(at, { kind: "answer", sdp }),
      (e: unknown) => {
        if (this.at !== at) return;
        this.o.failed("the answer", e);
        this.end("the answer failed");
        this.safely("the answer", () => no("unsupported"));
      },
    );
  }

  private shows(at: Call): void {
    at.shown = true;
    this.show({ is: "picture" }, "new pictures");
    const now = performance.now();
    if (at.saidAt !== null && now - at.saidAt < REPEAT_MS) return;
    at.saidAt = now;
    this.say(at, { kind: "shows", on: true });
  }

  private lose(at: Call): void {
    at.saidAt = null;
    at.goodSince = null;
    this.say(at, { kind: "shows", on: false });
    this.show(
      ++this.lost >= MAX_LOST ? { is: "nothing" } : { is: "text", why: "lost" },
      "no new picture for 2 seconds",
    );
  }

  private say(at: Call, data: DistributiveOmit<VideoSignal, "call">): void {
    this.o.send(at.from, { ...data, call: at.call });
  }

  private show(window: Window, why: string): void {
    if (JSON.stringify(window) === JSON.stringify(this.window)) return;
    this.o.note?.(`${window.is}: ${why}`);
    this.window = window;
    if (window.is === "text") this.textUntil = performance.now() + TEXT_MS[window.why];
    this.o.changed(window);
  }

  private end(why: string): void {
    const { at } = this;
    this.at = null;
    if (this.window.is === "picture") this.show({ is: "nothing" }, why);
    at?.receiver.close();
  }

  private safely(step: string, work: () => unknown): void {
    try {
      work();
    } catch (e) {
      this.o.failed(step, e);
      this.at = null;
      this.show({ is: "nothing" }, "an error");
    }
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
