import type { Crop } from "@knurl/detector-onnx";

/** Smaller moves than this part of the square are left alone, or the picture would never stand still. */
const MOVED = 0.03;
/** Someone who walks past or bumps the stand doesn't move the board for this long. */
const MOVED_FOR_MS = 2000;

/** The square around the board that the TV shows: it only follows the board when that has really moved. */
export class SteadySquare {
  private square: Crop | null = null;
  private movedSince: number | null = null;

  /** Where the board is in this look. */
  seen(next: Crop, at: number): void {
    const { square } = this;
    if (!square) return this.put(next);
    const middle = (s: Crop) => [s.x + s.size / 2, s.y + s.size / 2] as const;
    const [[x, y], [nextX, nextY]] = [middle(square), middle(next)];
    const move = Math.max(Math.abs(nextX - x), Math.abs(nextY - y), Math.abs(next.size - square.size));
    if (move <= MOVED * square.size) this.movedSince = null;
    else if (this.movedSince === null) this.movedSince = at;
    else if (at - this.movedSince >= MOVED_FOR_MS) this.put(next);
  }

  current(): Crop | null {
    return this.square;
  }

  /** The camera's picture has another shape: the old place means nothing in it. */
  forget(): void {
    this.square = this.movedSince = null;
  }

  private put(square: Crop): void {
    this.square = square;
    this.movedSince = null;
  }
}
