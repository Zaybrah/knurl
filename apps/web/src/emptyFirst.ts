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
 *
 * With an empty board while the turn has darts in the score, they came out before it looked, and the next throw can be
 * the next player's. So that turn is left to people: the camera counts nothing in it and doesn't end it, whatever goes in
 * or out of the board. Also when it starts again after it couldn't count for a while (see Twenty), whatever is in the
 * board: other darts can be in it by then.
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
  /** The turn that is left to people. It stays that turn: an undo can bring it back. */
  private left: string | null = null;
  /** It is that turn now. */
  private isLeft = false;
  /** Whether the last event counted. */
  passed = true;

  /**
   * `turn`: which turn it is now, false without a game, or null when that isn't known yet. `onWait`: which start it is
   * that waits, or null when it no longer does. `onEmpty`: the board is empty, so what comes next is new. Not for a
   * takeout that counts, which says so itself. `scored`: how many darts the turn has in the score. `onLeft`: which turn is
   * left to people now, or null when it is over: what the camera sees at that moment is old.
   */
  constructor(
    private readonly turn: () => string | false | null,
    private readonly onWait: (start: number | null) => void,
    private readonly onEmpty: () => void,
    private readonly scored: () => number = () => 0,
    private readonly onLeft: (turn: string | null) => void = () => undefined,
  ) {}

  /** Whether it hasn't seen an empty board yet: what the camera sees can be from before it started. */
  isWaiting(): boolean {
    return this.waiting;
  }

  /** Each look of the model, before the events that follow from it. */
  look(look: Look): void {
    if (this.isUpToPeople() || !this.waits()) return;
    if (look.boardFound) this.looks++;
    this.empty = looksEmpty(look) ? this.empty + 1 : 0;
    // Before it hears of the game, it can't know whose darts came out.
    if (this.darts > 0 || this.empty < EMPTY_LOOKS || this.from === null) return;
    this.isEmpty();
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
      if (e.status === "starting") this.start(e.again === true);
      return true;
    }
    // Also not what it saw in that turn when it ends just now.
    const was = this.isLeft;
    if (this.isUpToPeople() || was) return false;
    // It says nothing about the board: while it waits, it goes on waiting.
    if (e.type === "unsure") return true;
    if (e.type === "aside") return !this.waits();
    if (!this.waits()) {
      this.ended = false;
      return true;
    }
    if (e.type === "dart") {
      this.darts++;
      return false;
    }
    if (this.from === null) {
      this.darts = this.empty = 0;
      return false;
    }
    // Someone may have ended that turn already.
    const ends = this.turn() === this.from;
    if (ends) this.stop();
    else this.isEmpty();
    return ends;
  }

  /** Whether the turn that is played now is left to people. */
  private isUpToPeople(): boolean {
    const isLeft = this.left !== null && this.turn() === this.left && this.scored() > 0;
    if (isLeft !== this.isLeft) {
      this.isLeft = isLeft;
      if (this.waiting) this.stop();
      this.onLeft(isLeft ? this.left : null);
    }
    return isLeft;
  }

  private start(again: boolean): void {
    this.darts = this.empty = this.looks = 0;
    this.ended = false;
    this.from = this.turn();
    if (again) this.leave();
    this.waiting = !this.isUpToPeople() && this.from !== false;
    this.onWait(this.waiting ? ++this.starts : null);
  }

  private waits(): boolean {
    if (this.waiting && this.from === null) {
      this.from = this.turn();
      if (this.from === false) this.stop();
    }
    return this.waiting;
  }

  /** It waited for this. If the turn has darts in the score, somebody took them out. */
  private isEmpty(): void {
    this.stop();
    this.onEmpty();
    this.leave();
  }

  /** Leaves the rest of the turn to people, if it has darts in the score. */
  private leave(): void {
    if (this.scored() === 0) return;
    this.left = this.turn() || null;
    this.isUpToPeople();
  }

  private stop(): void {
    this.waiting = false;
    this.onWait(null);
  }
}
