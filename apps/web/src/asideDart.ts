import type { ServerMessage } from "@knurl/protocol";
import type { DetectorEvent } from "@knurl/protocol/detector";

interface Turn {
  game: string;
  turn: number;
}

/**
 * The turn in which the camera set a dart aside (see DetectorEvent), for as long as somebody still has to look whether it is
 * in the score: until that turn has a dart that this camera didn't count, or three, until it is over, or the board is
 * empty. A person or another camera can have entered it before this one saw it. Not until this camera counts one: that is
 * the next dart, and this one is still missing.
 */
export class AsideDart {
  private turn: Turn | null = null;
  /** How many darts this camera counted, and in which turn that was. */
  private own: Turn & { darts: number } = { game: "", turn: -1, darts: 0 };
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly current = (): Turn | null => this.turn;

  /**
   * `now`: for a dart the turn in which it counts, and otherwise the one that is on after this, also when the server doesn't
   * know that yet, with the darts in its score. Null when nothing counts.
   */
  event(e: DetectorEvent, now: (Turn & { darts: number }) | null): void {
    if (e.type === "aside")
      this.set(e.aside && now && now.darts <= this.ownIn(now) ? { game: now.game, turn: now.turn } : null);
    else if (e.type === "dart" && now) this.own = { game: now.game, turn: now.turn, darts: this.ownIn(now) + 1 };
    // It looks from scratch, and doesn't know any more what it had set aside.
    else if (e.type === "status" && e.status === "starting") this.set(null);
  }

  received(m: ServerMessage): void {
    if (!this.turn || m.type !== "state") return;
    const { game, cause } = m;
    if (game?.id !== this.turn.game) return this.set(null);
    const { turnIndex } = game.summary;
    // The turn before can still be on for the server. After an undo people go on with that one, and it is about that.
    if (turnIndex < this.turn.turn) return cause?.command.type === "undo" ? this.set(null) : undefined;
    const darts = game.turns.at(-1);
    const known = !Array.isArray(darts) || darts.length >= 3 || darts.length > this.ownIn(this.turn);
    const tapped = cause?.command.type === "throw" && cause.command.source === "manual";
    if (turnIndex > this.turn.turn || known || tapped) this.set(null);
  }

  private ownIn({ game, turn }: Turn): number {
    return this.own.game === game && this.own.turn === turn ? this.own.darts : 0;
  }

  private set(turn: Turn | null): void {
    if (turn === this.turn) return;
    this.turn = turn;
    for (const listener of this.listeners) listener();
  }
}
