import { DARTS_PER_TURN, roundPosition, type BullDart } from "@knurl/rules";
import { AVERAGE_MM, RULES } from "./rules";
import { gapMm, stronger, type Sighting } from "./sighting";
import { SETTLE_MS, VisitMerge, type ReportOptions } from "./visit-merge";

const fromMiddle = ({ x = 0, y = 0 }: Sighting) => roundPosition(Math.hypot(x, y));

/** One dart, from what each camera made of it. */
export function bullDart(readings: readonly Sighting[]): BullDart {
  const best = readings.reduce((a, b) => (stronger(b, a) ? b : a));
  if (readings.every((a) => readings.every((b) => (gapMm(a, b) ?? 0) <= AVERAGE_MM))) {
    const mean = (of: (r: Sighting) => number) => readings.reduce((sum, r) => sum + of(r), 0) / readings.length;
    return { mm: fromMiddle({ ...best, x: mean((r) => r.x!), y: mean((r) => r.y!) }) };
  }
  // One of them has the wrong spot, and nobody knows which one.
  const all = readings.map(fromMiddle);
  return { mm: fromMiddle(best), least: Math.min(...all), most: Math.max(...all) };
}

/**
 * What the cameras see while people throw for the bull: one visit for the whole round, of which each dart is somebody
 * else's. In memory only: after a restart nobody knows what the cameras missed.
 */
export class BullCameras {
  merge = new VisitMerge(RULES);
  /** When the last new dart came in. */
  private addedAt = -Infinity;
  private hadMore = false;
  /** Of the rounds before, while those darts can still be in the board. */
  private left: VisitMerge[] = [];
  /** The darts of this round came out, or there were none. */
  isEmpty = false;

  newRound(): void {
    if (!this.isEmpty) this.left.push(this.merge);
    this.merge = new VisitMerge(RULES);
    this.addedAt = -Infinity;
    this.hadMore = false;
  }

  /** One of a round before, that this camera sees only now. */
  isOld(camera: string, visit: number, sighting: Sighting): boolean {
    const how = { othersWatching: true, visit, confirmOnly: true };
    return this.left.some((merge) => merge.report(camera, sighting, how).outcome === "merged");
  }

  /** What can still be in the board when the game begins. */
  get inBoard(): readonly VisitMerge[] {
    return [this.merge, ...this.left];
  }

  /**
   * False when nobody can say whose darts these are: two new ones came so shortly after each other that the camera only began
   * to see them then. Two people don't throw that fast.
   */
  saw(camera: string, sighting: Sighting, options: ReportOptions): boolean {
    const isFull = this.merge.darts.length === DARTS_PER_TURN;
    const { changes, outcome } = this.merge.report(camera, sighting, options);
    if (this.merge.hasFourthDart || (isFull && outcome === "late")) this.hadMore = true;
    if (!changes.some((c) => c.type === "add")) return true;
    const isSoon = sighting.at - this.addedAt < SETTLE_MS;
    this.addedAt = sighting.at;
    this.isEmpty = false;
    return !isSoon;
  }

  /** `othersWatching`: another camera can still see darts there. */
  tookOut(othersWatching: boolean): void {
    this.isEmpty = true;
    this.left = [];
    if (!othersWatching) this.merge.boardIsEmpty();
  }

  /** The darts of the first so many players. */
  darts(players: number): BullDart[] {
    return this.merge.darts.slice(0, players).map((_, i) => bullDart(this.merge.readingsOf(i)));
  }

  /** They saw more darts than that. */
  hasMore(players: number): boolean {
    return this.hadMore || this.merge.darts.length > players;
  }

  /** From when on no camera changes the last dart any more. */
  get settledAt(): number {
    return this.addedAt + SETTLE_MS;
  }
}
