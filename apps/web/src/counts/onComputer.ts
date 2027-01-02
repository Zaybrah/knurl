import type { ClientMessageInput, ServerMessage } from "@knurl/protocol";
import type { CountsHere, CountsHereState } from "./computer";
import { keepKey, keptKey } from "./countKey";
import { mayCount } from "./isComputer";
import type { Trial } from "./trialType";

/** The phones still have to hear that it stops. */
const GOODBYE_MS = 1000;

export interface OnComputerState {
  /** This computer may be able to look for camera phones, and this server lets it. */
  may: boolean;
  /** Somebody pressed for it here, or did before a reload. */
  on: { trial: Trial; counts: CountsHere; state: CountsHereState } | null;
  /** Its code couldn't be loaded. */
  failed: boolean;
}

/**
 * For the page with the score, when that is on a computer. The rest is only loaded when somebody presses for it. Until then the
 * phones in the room only hear that there is such a computer.
 */
export class OnComputer {
  private state: OnComputerState = { may: false, on: null, failed: false };
  private readonly listeners = new Set<() => void>();
  private send: ((m: ClientMessageInput) => void) | null = null;
  /** What a computer that begins later has to know. */
  private welcome: ServerMessage | null = null;
  private members: ServerMessage | null = null;
  private isLoading = false;
  private isOver = false;
  private tried: Promise<boolean> | null = null;

  constructor(
    private readonly room: string,
    private readonly load: () => Promise<Trial> = () => import("./trial"),
    private readonly may: () => Promise<boolean> = mayCount,
  ) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): OnComputerState => this.state;

  received(m: ServerMessage): void {
    if (m.type === "welcome") {
      this.welcome = m;
      if (m.counts) void this.look();
      else this.tell({ may: false });
    } else if (m.type === "members") this.members = m;
    this.state.on?.counts.received(m);
  }
  connected(send: ((m: ClientMessageInput) => void) | null): void {
    this.send = send;
    if (this.state.on) this.state.on.counts.connected(send);
    else this.saysCan();
  }

  private async look(): Promise<void> {
    const may = await (this.tried ??= this.may());
    if (this.isOver || this.state.may === may) return;
    this.tell({ may });
    // A reload, or the browser brought the tab back: nobody has to press again.
    if (may && keptKey(this.room) !== null) void this.begin();
    else this.saysCan();
  }
  private saysCan(): void {
    if (this.state.may && !this.isLoading) this.send?.({ type: "count.offer", state: "can" });
  }

  /** Somebody presses for it. */
  async begin(): Promise<void> {
    const before = this.state.on;
    if (this.isLoading || before?.state.is === "loading" || before?.state.is === "offers") return;
    // Another tab is the computer of before now.
    if (before?.state.is === "taken") keepKey(this.room, null);
    before?.counts.close();
    this.isLoading = true;
    this.tell({ on: null, failed: false });
    try {
      const trial = await this.load();
      if (this.isOver) return;
      const counts = trial.countsHere(this.room);
      const tell = () => this.tell({ on: { trial, counts, state: counts.current() } });
      counts.subscribe(tell);
      if (this.welcome) counts.received(this.welcome);
      if (this.members) counts.received(this.members);
      counts.connected(this.send);
      tell();
    } catch {
      this.tell({ failed: true });
    } finally {
      this.isLoading = false;
    }
  }
  /** Each phone goes on by itself, and its yes is over. */
  stop(): void {
    const { on } = this.state;
    if (!on) return;
    keepKey(this.room, null);
    on.counts.stop();
    this.tell({ on: null });
    setTimeout(() => on.counts.close(), GOODBYE_MS);
    this.saysCan();
  }
  close(): void {
    this.isOver = true;
    this.state.on?.counts.close();
    this.listeners.clear();
  }

  private tell(more: Partial<OnComputerState>): void {
    this.state = { ...this.state, ...more };
    for (const listener of this.listeners) listener();
  }
}
