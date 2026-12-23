import type { DetectorEvent } from "@knurl/protocol/detector";

/** As many looks as it takes to see that the darts were taken out: one look without them can be a miss. */
export const EMPTY_LOOKS = 5;

/** What the model saw in one look. */
interface Look {
  boardFound: boolean;
  darts: readonly { segment: string }[];
}

/**
 * A camera that starts during a game only counts once it has seen an empty board. Someone may have tapped in what is
 * there, and then it would count twice; or it is from the player before.
 */
export class EmptyFirst {
  private waiting = false;
  /** It started before it was known whether there is a game: then it waits, until it hears that there is none. */
  private unsure = false;
  /** The darts it counted meanwhile: those have to come out. */
  private darts = 0;
  private empty = 0;
  private starts = 0;
  /** Whether the last event counted. */
  passed = true;

  /**
   * `playing`: whether a game is going on now, or null when that isn't known yet. `onWait`: which start it is that waits, or null when it no longer does.
   * `onEmpty`: the board is empty, so what comes next is new.
   */
  constructor(
    private readonly playing: () => boolean | null,
    private readonly onWait: (start: number | null) => void,
    private readonly onEmpty: () => void,
  ) {}

  /** Each look of the model, before the events that follow from it. */
  look({ boardFound, darts }: Look): void {
    if (!this.waits()) return;
    // Outside the double ring it can be print on the board, which never goes away. Darts there score nothing.
    this.empty = boardFound && darts.every((d) => d.segment === "MISS") ? this.empty + 1 : 0;
    if (this.darts === 0 && this.empty >= EMPTY_LOOKS) this.done();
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
    if (!this.waits()) return true;
    if (e.type === "dart") this.darts++;
    else this.done();
    return false;
  }

  private start(): void {
    this.darts = this.empty = 0;
    const playing = this.playing();
    this.waiting = playing !== false;
    this.unsure = playing === null;
    this.onWait(this.waiting ? ++this.starts : null);
  }

  private waits(): boolean {
    if (this.waiting && this.unsure) {
      const playing = this.playing();
      this.unsure = playing === null;
      if (playing === false) {
        this.waiting = false;
        this.onWait(null);
      }
    }
    return this.waiting;
  }

  private done(): void {
    this.waiting = false;
    this.onWait(null);
    this.onEmpty();
  }
}
