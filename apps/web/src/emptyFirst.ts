import type { DetectorEvent } from "@knurl/protocol/detector";

/** As many looks as it takes to see that the darts were taken out: one look without them can be a miss. */
export const EMPTY_LOOKS = 5;

/** What the model saw in one look. */
interface Look {
  boardFound: boolean;
  darts: readonly { segment: string }[];
}

/** Outside the double ring it can be print on the board, which never goes away. Darts there score nothing. */
export const looksEmpty = ({ boardFound, darts }: Look): boolean =>
  boardFound && darts.every((d) => d.segment === "MISS");

/**
 * A camera that starts during a game only counts darts once it has seen an empty board. Someone may have tapped in what
 * is there, and then it would count twice; or it is from the player before. When those darts come out, that ends the turn
 * in which the camera started: otherwise the next player's darts would go to that turn.
 */
export class EmptyFirst {
  private waiting = false;
  /** The turn it started in. Null when it started before that was known: then it waits until it hears of no game. */
  private from: string | false | null = false;
  /** The darts it saw meanwhile: those have to come out. */
  private darts = 0;
  private empty = 0;
  /** The looks at the board since the start. */
  private looks = 0;
  /** It stopped waiting because a person ended the visit. */
  private ended = false;
  private starts = 0;
  /** Whether the last event counted. */
  passed = true;

  /**
   * `turn`: which turn it is now, false without a game, or null when that isn't known yet. `onWait`: which start it is
   * that waits, or null when it no longer does. `onEmpty`: the board is empty, so what comes next is new. Not for a
   * takeout that counts, which says so itself.
   */
  constructor(
    private readonly turn: () => string | false | null,
    private readonly onWait: (start: number | null) => void,
    private readonly onEmpty: () => void,
  ) {}

  /** Each look of the model, before the events that follow from it. */
  look(look: Look): void {
    if (!this.waits()) return;
    if (look.boardFound) this.looks++;
    this.empty = looksEmpty(look) ? this.empty + 1 : 0;
    if (this.darts > 0 || this.empty < EMPTY_LOOKS) return;
    this.stop();
    this.onEmpty();
  }

  /**
   * A person ended the visit. What the camera sees now is old and doesn't count (see TurnTracker), so it can begin, also
   * with something in the board that never goes away. Not when it has hardly looked: then it doesn't know what is old.
   */
  visitOver(): void {
    if (!this.waits() || this.looks < EMPTY_LOOKS) return;
    this.ended = true;
    this.stop();
  }

  /** That was undone: the darts in the board are those of the visit again, and somebody may have tapped them in. */
  visitBack(): void {
    if (!this.ended) return;
    this.ended = false;
    this.waiting = true;
    this.onWait(this.starts);
  }

  /** Whether this event counts. */
  passes(e: DetectorEvent): boolean {
    this.passed = this.judge(e);
    return this.passed;
  }

  private judge(e: DetectorEvent): boolean {
    if (e.type === "status") {
      if (e.status === "starting") this.start();
      return true;
    }
    // It says nothing about the board: while it waits, it goes on waiting.
    if (e.type === "unsure") return true;
    if (!this.waits()) {
      this.ended = false;
      return true;
    }
    if (e.type === "dart") {
      this.darts++;
      return false;
    }
    if (e.type === "letGo") {
      this.darts = e.left;
      return false;
    }
    // Someone may have ended that turn already. The next one has no darts in the board.
    const ends = this.turn() === this.from;
    this.stop();
    if (!ends) this.onEmpty();
    return ends;
  }

  private start(): void {
    this.darts = this.empty = this.looks = 0;
    this.ended = false;
    this.from = this.turn();
    this.waiting = this.from !== false;
    this.onWait(this.waiting ? ++this.starts : null);
  }

  private waits(): boolean {
    if (this.waiting && this.from === null) {
      this.from = this.turn();
      if (this.from === false) this.stop();
    }
    return this.waiting;
  }

  private stop(): void {
    this.waiting = false;
    this.onWait(null);
  }
}
