import type { GameState } from "@knurl/rules";

/** With several cameras, a second one can still change a dart that just landed. Most do so within this time. */
export const SETTLE_MS = 1000;

export interface Caller {
  calls: (before: GameState, now: GameState) => string[];
  speak: (phrases: string[]) => void;
}

/** When the caller speaks: about what changed since the last time, at once or after a moment. */
export class CallTiming {
  private heard: { id: string; game: GameState } | null = null;
  private latest: GameState | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private caller: Caller | null = null;

  /** A state of the game. The first one is only where it starts. `settle`: the score may still change by itself. */
  see(id: string, game: GameState, settle: boolean, caller: Caller): void {
    this.caller = caller;
    if (this.heard?.id !== id) {
      this.forget();
      this.heard = { id, game };
      return;
    }
    this.latest = game;
    if (this.timer !== undefined) return;
    if (settle && caller.calls(this.heard.game, game).length > 0) this.timer = setTimeout(() => this.say(), SETTLE_MS);
    else this.say();
  }

  /** What comes next is a first state again. */
  forget(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.heard = this.latest = null;
  }

  private say(): void {
    this.timer = undefined;
    const { heard, latest } = this;
    if (!heard || !latest) return;
    this.heard = { id: heard.id, game: latest };
    this.caller?.speak(this.caller.calls(heard.game, latest));
  }
}
