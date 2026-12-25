import type { ServerMessage } from "@knurl/protocol";

/**
 * Whether anything happened in the game between two moments, also when the score is the same again, such as after a Next
 * and an undo. The server gives every state another number.
 */
export function whatHappened() {
  let connections = 0;
  let state = 0;
  let isOpen = false;
  let waiting = 0;
  return {
    received(m: ServerMessage): void {
      if (m.type === "welcome") connections++;
      else if (m.type === "state") state = m.seq;
    },
    /** `queued`: how many commands of this phone are still on their way. */
    connected(open: boolean, queued: number): void {
      isOpen = open;
      waiting = queued;
    },
    /** The same twice: nothing happened. Null without a connection, because then this phone can't know. */
    now: (): string | null => (isOpen ? `${connections} ${state} ${waiting}` : null),
  };
}
