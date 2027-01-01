import { CALIBRATION_MM, homography, type Point } from "./board";

/** In mm from the bull: x to the right, y up and z out of the board, towards the player. */
export interface PhonePlace {
  x: number;
  y: number;
  z: number;
}

type Three = [number, number, number];
const dot = (a: Three, b: Three) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const times = (a: Three, k: number): Three => [a[0] * k, a[1] * k, a[2] * k];
const size = (a: Three) => Math.hypot(...a);

/** The lens, as its focal length in the longest side of the picture. Outside this it isn't one. */
const LENS = { least: 0.6, most: 6 };
/** The two directions on the board may differ this much in length, and be this much off square, before the points don't fit. */
const MISFIT = 0.1;

/**
 * Where the camera is, from the four calibration points. The lens is worked out from them too, because browsers don't say
 * it, and it takes the middle of the picture for the middle of the lens. Null when no camera sees a flat board like this:
 * then an arm was in the way, or a point is on the wrong wire.
 */
export function phonePlace(calibration: readonly Point[], frame: { width: number; height: number }): PhonePlace | null {
  const long = Math.max(frame.width, frame.height);
  const points = calibration.map((p) => ({ x: (p.x - frame.width / 2) / long, y: (p.y - frame.height / 2) / long }));
  const h = homography(CALIBRATION_MM, points);
  if (!h) return null;
  // The columns: one mm to the right on the board, one mm up, and the bull.
  let right: Three = [h[0]!, h[3]!, h[6]!];
  let up: Three = [-h[1]!, -h[4]!, -h[7]!];
  let bull: Three = [h[2]!, h[5]!, h[8]!];
  const square = right[0] * up[0] + right[1] * up[1];
  const even = (right[0] ** 2 + right[1] ** 2 - up[0] ** 2 - up[1] ** 2) / 2;
  const [b0, b1] = [right[2] * up[2], (right[2] ** 2 - up[2] ** 2) / 2];
  const lens2 = -(square * b0 + even * b1) / (square * square + even * even);
  const lens = Math.min(LENS.most, Math.max(LENS.least, lens2 > 0 ? 1 / Math.sqrt(lens2) : LENS.most));
  const seen = (v: Three): Three => [v[0] / lens, v[1] / lens, v[2]];
  [right, up, bull] = [seen(right), seen(up), seen(bull)];
  const scale = Math.sqrt(size(right) * size(up));
  const misfit = Math.max(Math.abs(Math.log(size(right) / size(up))), Math.abs(dot(right, up)) / scale ** 2);
  if (!(misfit < MISFIT)) return null;
  const x = times(right, 1 / size(right));
  const rest = up.map((v, i) => v / scale - x[i]! * (dot(x, up) / scale)) as Three;
  const y = times(rest, 1 / size(rest));
  const z: Three = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  const at = times(bull, -1 / scale);
  const place = { x: dot(x, at), y: dot(y, at), z: dot(z, at) };
  // The board and its mirror image fit equally well, and the camera is always in front.
  return place.z < 0 ? { x: -place.x, y: -place.y, z: -place.z } : place;
}

/** The middle one of so many looks: an arm in front of a point moves it in one look, or a few. */
const LOOKS = 5;
/** Nobody knows where the phone is when the points haven't fit for this long, in ms. */
const KNOWN_FOR = 2000;
/** It stays where it was until it is this far from there, in mm: so it hardly ever changes, and the log can say each change. */
const STAYS = 25;

/** Where the phone is, steady enough to go by. */
export class SteadyPlace {
  private last: PhonePlace[] = [];
  private fitAt = -Infinity;
  private place: PhonePlace | null = null;

  /** Each look with the board in it. Null: not known, or not any more. */
  seen(calibration: readonly Point[], frame: { width: number; height: number }, at: number): PhonePlace | null {
    const now = phonePlace(calibration, frame);
    if (now) {
      this.last = [...this.last, now].slice(-LOOKS);
      this.fitAt = at;
    }
    if (at - this.fitAt > KNOWN_FOR) this.forget();
    if (this.last.length < LOOKS) return this.place;
    const middle = (of: (p: PhonePlace) => number) => Math.round(this.last.map(of).sort((a, b) => a - b)[LOOKS >> 1]!);
    const next = { x: middle((p) => p.x), y: middle((p) => p.y), z: middle((p) => p.z) };
    const from = this.place;
    if (!from || Math.hypot(next.x - from.x, next.y - from.y, next.z - from.z) > STAYS) this.place = next;
    return this.place;
  }

  /** The phone or the board stands elsewhere now. */
  forget(): void {
    this.last = [];
    this.place = null;
  }
}
