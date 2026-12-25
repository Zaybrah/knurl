import { isIn, type BoardPlace } from "./twenty";

/** Shorter than anyone needs to read a number. A second tap that was meant for something else comes sooner. */
export const READ_MS = 500;

/**
 * Which part of the board somebody read who presses now. None when it wasn't there long enough: then the press was meant
 * for something else, or for the number that was there just before.
 */
export class SeenPlace {
  private first: { place: BoardPlace; at: number } | null = null;
  private last: BoardPlace | null = null;

  /** What is on the screen now, or null when nobody can see it. */
  shows(place: BoardPlace | null, at: number): void {
    this.last = place;
    if (!place) this.first = null;
    else if (!this.first || !isIn(place, this.first.place)) this.first = { place, at };
  }

  read(at: number): BoardPlace | null {
    return this.first && at - this.first.at >= READ_MS ? this.last : null;
  }
}
