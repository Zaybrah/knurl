import type { ClientMessageInput, ServerMessage } from "@knurl/protocol";
import type { GameState } from "@knurl/rules";
import { reportError } from "../errors";
import { canReceive, videoReceiver } from "./videoReceiver";
import { Watching, type Window } from "./watching";

const LOOK_MS = 250;

/** Where the window goes and how large it is, in units of the TV's canvas. Null when the game leaves no room for it. */
export function cameraPlace(game: GameState): { at: "rail-top" | "rail" | "marks" | "table"; size: number } | null {
  const players = game.log.config.players.length;
  if (game.kind === "cricket") {
    if (players === 1) return { at: "table", size: 640 };
    return players === 2 ? { at: "marks", size: 480 } : null;
  }
  if (players > 4) return null;
  return { at: players === 1 ? "rail-top" : "rail", size: players === 4 ? 456 : 504 };
}

/** A phone's camera on this screen. It keeps its own errors: the score goes on whatever happens here. */
export class OnScreen {
  /** One for as long as the page is open: some browsers stop a video when its element is replaced. */
  readonly video = Object.assign(document.createElement("video"), { muted: true, playsInline: true });
  private readonly watching: Watching;
  private readonly listeners = new Set<() => void>();
  private send: (m: ClientMessageInput) => void = () => undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private room = { game: null as string | null, phone: null as string | null, hasRoom: true };

  constructor() {
    this.watching = new Watching({
      send: (to, data) => this.send({ type: "video.signal", to, data }),
      receiver: canReceive() ? () => videoReceiver(this.video) : null,
      changed: () => {
        for (const listener of this.listeners) listener();
      },
      // In this browser's own console, to find out why a picture went.
      note: (what) => console.info(`Camera on this screen, ${new Date().toLocaleTimeString("en-GB")}: ${what}`),
      // Only which step and what kind of error: a browser can put an address from this home in its message.
      failed: (step, e) =>
        reportError(new Error(`Camera on this screen: ${step} failed (${e instanceof Error ? e.name : typeof e})`)),
    });
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): Window => this.watching.current();

  connected(send: (m: ClientMessageInput) => void): void {
    this.send = send;
  }

  received(m: ServerMessage): void {
    if (m.type === "members") this.update({ phone: m.members.find((o) => o.camera?.video)?.clientId ?? null });
    else if (m.type === "video.signal") this.watching.received(m.from, m.data);
  }

  /** `game`: the one that is on the screen now. */
  playing(game: string | null, hasRoom: boolean): void {
    this.update({ game, hasRoom });
  }

  start(): void {
    this.timer = setInterval(() => this.watching.look(), LOOK_MS);
  }

  close(): void {
    clearInterval(this.timer);
    this.watching.close();
  }

  private update(next: Partial<OnScreen["room"]>): void {
    this.room = { ...this.room, ...next };
    this.watching.update(this.room);
  }
}
