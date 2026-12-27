import type { GameSnapshot, ServerMessage } from "@knurl/protocol";
import type { DetectedDart, Detector, DetectorEvent } from "@knurl/protocol/detector";
import { isComputer } from "@knurl/rules";

type Count = Required<Pick<Detector, "visitOver" | "visitBack">> & {
  newGame?(): void;
  /** `left`: how many darts the visit still has in the score. */
  noDart?(dart: DetectedDart, left: number): void;
  /** What it sees can be from before it started. */
  isWaiting?(): boolean;
};

interface Turn {
  game: string;
  turn: number;
  /** The computer is up: nothing counts. */
  isComputers: boolean;
  /** Somebody can start the next leg. */
  isLegOver: boolean;
}

const turnOf = ({ id, config, summary }: GameSnapshot): Turn => ({
  game: id,
  turn: summary.turnIndex,
  isComputers: !summary.finished && isComputer(config, summary.currentPlayer),
  isLegOver: summary.legWinner !== null,
});

/**
 * Tells the camera's own count when a person ended the visit, with Darts out here or Next on another device, and when
 * someone took that back. Otherwise a visit that got stuck, for example on something that the model takes for a dart,
 * stays stuck. A takeout that another camera saw doesn't count: this one will see it too, and the server sorts it out.
 * Unless this one doesn't know whether the darts are out: then the other one is the answer, also when that came first.
 * Otherwise the next player's darts would go to the visit that it still holds. Also when somebody says that it counted
 * something that was never a dart. And unless this one still waits for an empty board (see EmptyFirst): it isn't sure what
 * is old, and may never see one. Another one at this board did, just now. Until then this one counted nothing, so it can't
 * lose a dart by it.
 *
 * The end of the computer's turn is like a Next: what is in the board then was never for the next turn.
 */
export function visitEnds() {
  let counts: readonly Count[] = [];
  let now: Turn | null = null;
  /** The visit that the count still holds, since a person ended it. */
  let over: number | null = null;
  let unsure = false;
  /** The visit that another camera ended, while the count may still hold darts of it. */
  let past: number | null = null;
  let me: string | undefined;
  let heard = false;
  /** `early`: nobody has thrown in the turn that begins, so a dart that this one counted since the visit before is missing. */
  const end = (turn: number, early = false) => {
    // Darts that can be of an earlier turn are nobody's question.
    const sets = early && past === null && !counts.some((c) => c.isWaiting?.());
    unsure = false;
    past = null;
    // The first one: after two Nexts in a row, one undo doesn't bring the darts of this visit back.
    over ??= turn;
    for (const c of counts) c.visitOver(sets);
  };
  return {
    /** Who has to know. */
    follow: (...all: readonly Count[]) => {
      counts = all;
    },
    /** Darts out on this phone's own page, in this turn. Next leg after the computer won says nothing about the darts. */
    clear: (turn: number) => {
      if (!now?.isComputers || !now.isLegOver) end(turn);
    },
    /** The camera counts again after a turn that was left to people: what is in the board is old. */
    countsAgain: () => {
      for (const c of counts) c.visitOver();
    },
    /** A person says that the board is empty: what the camera sees there is old. No undo brings that back. */
    boardIsEmpty: () => end(-1),
    received: (m: ServerMessage) => {
      if (m.type === "welcome") me = m.clientId;
      if (m.type !== "state") return;
      const before = now;
      now = m.game && turnOf(m.game);
      if (now?.game !== before?.game) over = past = null;
      // A dart that was thrown just before it isn't for this game, also when the camera needs one more look to count it.
      if (heard && now && now.game !== before?.game) for (const c of counts) c.newGame?.();
      heard = true;
      if (!now || !before || now.game !== before.game) return;
      if (before.isComputers && m.cause?.command.type !== "undo") {
        // When it is up again, still nothing counts. The state after its turn has no cause.
        if (now.turn > before.turn && !now.isComputers) end(before.turn, now.turn === before.turn + 1);
        return;
      }
      if (!m.cause) return;
      const { command, by, noDart } = m.cause;
      if (noDart) {
        const visit = m.game!.turns.at(-1);
        for (const c of counts) c.noDart?.(noDart, Array.isArray(visit) ? visit.length : 0);
      } else if (command.type === "undo") {
        if (past !== null && now.turn <= past) past = null;
        if (over === null || now.turn > over) return;
        over = null;
        for (const c of counts) c.visitBack();
      } else if (now.turn > before.turn) {
        // Of a camera at another board the server says nothing.
        const sawEmpty = by.clientId !== me && by.camera !== undefined && counts.some((c) => c.isWaiting?.());
        if (by.role !== "camera" || unsure || sawEmpty) end(before.turn);
        else if (by.clientId !== me) past ??= before.turn;
      }
    },
    /** The camera counted a dart or saw the board empty, so there is nothing to take back any more. */
    event: (e: DetectorEvent) => {
      if (e.type === "unsure") {
        unsure = e.unsure;
        if (unsure && past !== null) end(past);
        return;
      }
      if (e.type === "aside") return;
      if (e.type !== "status" || e.status === "starting") {
        over = past = null;
        unsure = false;
      }
    },
  };
}
