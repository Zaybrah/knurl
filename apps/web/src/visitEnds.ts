import { type GameSnapshot, isByPerson, type ServerMessage } from "@knurl/protocol";
import type { DetectedDart, Detector, DetectorEvent } from "@knurl/protocol/detector";
import { isComputer } from "@knurl/rules";

type Count = Required<Pick<Detector, "visitOver" | "visitBack">> & {
  newGame?(): void;
  /** A person changed something in the turn that is on now. */
  touched?(): void;
  /** `left`: how many darts the visit still has in the score. */
  noDart?(dart: DetectedDart, left: number): void;
  /** The server counts what it saw in the turn of the other home in this one, which has begun. */
  goesOn?(turn: number): void;
  /** What it sees can be from before it started. */
  isWaiting?(): boolean;
};

interface Turn {
  game: string;
  turn: number;
  /** The computer is up: nothing counts. */
  isComputers: boolean;
  /** Where its player throws, in a match between two homes. */
  board: number | undefined;
  /** Nobody can throw in it any more. */
  isClosed: boolean;
  /** Somebody can start the next leg. */
  isLegOver: boolean;
}

const turnOf = ({ id, config, summary }: GameSnapshot): Turn => ({
  game: id,
  turn: summary.turnIndex,
  isComputers: !summary.finished && isComputer(config, summary.currentPlayer),
  board: config.boards?.[summary.currentPlayer],
  isClosed: summary.turnClosed,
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
 * The end of the computer's turn is like a Next: what is in the board then was never for the next turn. So is the end of a
 * turn at the other board, in a match between two homes, unless the server holds a dart for the turn that begins. And a turn
 * at this board that is full goes over by itself there: nobody did that, so the state has no cause.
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
  let myBoard: number | undefined;
  /** The turn at this board for which the server holds something. */
  let held: number | undefined;
  /** The last turn that began after one of the other home, with nothing that waited for it. */
  let began: number | null = null;
  let heard = false;
  /** The round, while people throw for the bull. */
  let bull: string | null = null;
  /**
   * `early`: nobody has thrown in the turn that begins, so a dart that this one counted since the visit before is missing.
   * `landing`: one that it is only just beginning to see is of the turn that begins.
   */
  const end = (turn: number, early = false, landing = false) => {
    // Darts that can be of an earlier turn are nobody's question.
    const sets = early && past === null && !counts.some((c) => c.isWaiting?.());
    unsure = false;
    past = null;
    // The first one: after two Nexts in a row, one undo doesn't bring the darts of this visit back.
    over ??= turn;
    for (const c of counts) c.visitOver(sets, landing);
  };
  /** Nobody at this board can throw in it. */
  const isAway = ({ isComputers, board }: Turn) => isComputers || board !== myBoard;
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
      if (m.type === "welcome") [me, myBoard] = [m.clientId, m.board];
      if (m.type !== "state") return;
      const [before, wasHeld, bullBefore] = [now, held, bull];
      now = m.game && turnOf(m.game);
      bull = m.bull && !m.game ? `${m.bull.id} ${m.bull.round}` : null;
      held = m.held?.turn;
      if (now?.game !== before?.game) over = past = null;
      // A dart that was thrown just before it isn't for this game or this round for the bull, also when the camera needs one more look to count it.
      const begins = now ? now.game !== before?.game : bull !== null && bull !== bullBefore;
      if (heard && begins) for (const c of counts) c.newGame?.();
      heard = true;
      if (!now || !before || now.game !== before.game) return;
      if (isAway(before) && m.cause?.command.type !== "undo") {
        // When it is up again, still nothing counts. The state after its turn has no cause.
        if (now.turn <= before.turn || isAway(now)) return;
        if (wasHeld === now.turn) {
          for (const c of counts) c.goesOn?.(now.turn);
        } else {
          began = now.turn;
          // In a turn that is full the next dart is for the one that begins, as the server sees it too.
          const isFull = !before.isComputers && before.isClosed && !before.isLegOver;
          end(before.turn, now.turn === before.turn + 1, isFull);
        }
        return;
      }
      if (!m.cause) {
        if (before.board !== undefined && now.turn > before.turn) end(before.turn);
        return;
      }
      const { command, by, noDart } = m.cause;
      // Seen in the last moment of the turn of the other home, and the server counts it in this one.
      if (command.type === "throw" && command.source !== "manual" && by.clientId === me && began === now.turn) {
        // Not when somebody ended the visit since, with Darts out or because the board is empty.
        if (over === now.turn - 1) {
          over = null;
          for (const c of counts) c.visitBack();
        }
        for (const c of counts) c.goesOn?.(now.turn);
        return;
      }
      if (command.type === "undo") {
        if (past !== null && now.turn <= past) past = null;
        if (over !== null && now.turn <= over) {
          over = null;
          for (const c of counts) c.visitBack();
        }
        // A dart in the same place in the other board is another one.
        if (noDart && by.board === myBoard) {
          const visit = m.game!.turns.at(-1);
          for (const c of counts) c.noDart?.(noDart, Array.isArray(visit) ? visit.length : 0);
        }
      } else if (now.turn > before.turn) {
        // Of a camera at another board the server says nothing.
        const sawEmpty = by.clientId !== me && by.camera !== undefined && counts.some((c) => c.isWaiting?.());
        if (by.role !== "camera" || unsure || sawEmpty) end(before.turn);
        else if (by.clientId !== me) past ??= before.turn;
      }
      // After an undo it is the turn that came back. Otherwise one that the command itself ended isn't on any more.
      const isInIt =
        command.type === "undo" ||
        (now.turn === before.turn && (command.type !== "correct" || command.turn === now.turn));
      if (isInIt && !isAway(now) && isByPerson(m.cause)) for (const c of counts) c.touched?.();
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
