import type { LookThere } from "@knurl/detector-onnx";
import type { ClientMessageInput, ServerMessage } from "@knurl/protocol";
import type { Trial } from "./inAddress";
import type { ComputerForPhone, ComputerState } from "./phone";
import { savedYes } from "./savedYes";
import type { Who, WhyWho } from "./whoLooks";

/** What the camera page shows about it. */
export interface PhoneCounts {
  trial: Trial;
  computer: ComputerForPhone;
  state: ComputerState;
}

/**
 * For a computer in the room that can look for this phone. The code for it is only loaded once there is one, so most phones
 * never get it. Until then, and when it can't be loaded, this phone looks itself.
 */
export class ForPhone {
  private all: PhoneCounts | null = null;
  private readonly listeners = new Set<() => void>();
  private me: string | null = null;
  private members: ServerMessage | null = null;
  private send: ((m: ClientMessageInput) => void) | null = null;
  private game: string | null = null;
  private isLoading = false;
  private isOver = false;

  constructor(
    private readonly room: string,
    private readonly changed: (by: Who, why: WhyWho) => void,
    private readonly load: () => Promise<Trial> = () => import("./trial"),
  ) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): PhoneCounts | null => this.all;

  received(m: ServerMessage): void {
    if (m.type === "welcome") this.me = m.clientId;
    if (m.type !== "members") return this.all?.computer.received(m);
    // In a match between two homes only a computer at this phone's own board can look for it.
    const mine = m.members.find((o) => o.clientId === this.me);
    // The server takes no answer from a guest there.
    const here = { ...m, members: mine?.guest ? [] : m.members.filter((o) => o.board === mine?.board) };
    this.members = here;
    if (this.all) this.all.computer.received(here);
    // After a reload people have to hear that the computer that they chose isn't there.
    else if (here.members.some((o) => o.counts?.name) || savedYes(this.room) !== null) void this.start();
  }
  connected(send: ((m: ClientMessageInput) => void) | null): void {
    this.send = send;
    this.all?.computer.connected(send);
  }
  /** `game`: the one in which this phone's camera counts, or null. Only then pictures go out. */
  playing(game: string | null): void {
    this.game = game;
    this.all?.computer.playing(game);
  }
  /** Before each look at a picture. Undefined: this phone looks itself. */
  look(isEmpty: boolean): LookThere | undefined {
    return this.all?.computer.look(isEmpty);
  }
  close(): void {
    this.isOver = true;
    this.all?.computer.close();
  }

  private async start(): Promise<void> {
    if (this.isLoading) return;
    this.isLoading = true;
    try {
      const trial = await this.load();
      if (this.isOver) return;
      const computer = trial.computerFor(this.room, this.changed);
      const tell = () => {
        this.all = { trial, computer, state: computer.current() };
        for (const listener of this.listeners) listener();
      };
      computer.subscribe(tell);
      computer.connected(this.send);
      computer.playing(this.game);
      tell();
      if (this.members) computer.received(this.members);
    } catch {
      // The next list of who is here tries again.
    } finally {
      this.isLoading = false;
    }
  }
}
