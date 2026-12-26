import type { ServerMessage } from "@knurl/protocol";
import type { DetectorEvent } from "@knurl/protocol/detector";

interface Turn {
  game: string;
  turn: number;
}

/**
 * The turn in which the camera set a dart aside (see DetectorEvent), for as long as somebody still has to look whether it is
 * in the score: until people tap a dart in that turn, it has three, it is over, or the board is empty. Not until the camera
 * counts one: that is the next dart, and this one is still missing.
 */
export class AsideDart {
  private turn: Turn | null = null;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): Turn | null => this.turn;

  /** `now`: the turn that is on after this, also when the server doesn't know that yet. Null when nothing counts. */
  event(e: DetectorEvent, now: Turn | null): void {
    if (e.type === "aside") this.set(e.aside && now ? { game: now.game, turn: now.turn } : null);
    // It looks from scratch, and doesn't know any more what it had set aside.
    else if (e.type === "status" && e.status === "starting") this.set(null);
  }

  received(m: ServerMessage): void {
    if (!this.turn || m.type !== "state") return;
    const { game, cause } = m;
    if (game?.id !== this.turn.game) return this.set(null);
    const { turnIndex } = game.summary;
    // The turn before can still be on for the server.
    if (turnIndex < this.turn.turn) return;
    const darts = game.turns.at(-1);
    const full = !Array.isArray(darts) || darts.length >= 3;
    const tapped = cause?.command.type === "throw" && cause.command.source === "manual";
    if (turnIndex > this.turn.turn || full || tapped) this.set(null);
  }

  private set(turn: Turn | null): void {
    if (turn === this.turn) return;
    this.turn = turn;
    for (const listener of this.listeners) listener();
  }
}
