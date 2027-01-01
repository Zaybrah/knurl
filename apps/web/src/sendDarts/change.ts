/**
 * What changed between two small grey pictures of the same board. A dart is a small, sharp change. Light that changes is
 * a wide and soft one, and a phone that trembles moves everything by less than a dot.
 */

/** Of each side. The double ring is 58% of it, so a dot is 2.3 mm. */
export const SIDE = 256;
/** Grey values from 0 to 255, row by row. */
export type Grey = Float32Array;

/** From the middle: the board with its surround. Beyond it is wall. */
const RADIUS = 0.49 * SIDE;
const INSIDE = Uint8Array.from({ length: SIDE * SIDE }, (_, i) =>
  Number(Math.hypot((i % SIDE) + 0.5 - SIDE / 2, Math.floor(i / SIDE) + 0.5 - SIDE / 2) < RADIUS),
);
const ALL_INSIDE = INSIDE.reduce((sum, v) => sum + v, 0);

/** The phone may have moved by so many dots and still show the same board. Further, and nothing can be compared. */
const MOST_SHIFT = 4;
/** The light is compared over squares of this size: wider than a dart. */
const LIGHT = 24;
/** A dot is another one when it's so much lighter or darker than all the dots around it were. */
const APART = 14;
/** Fewer dots together than this is noise. A flight alone is about 60, and a barrel seen from its end about 15. */
const SMALLEST = 10;

/** Dots that changed and lie together. */
export type Patch = number[];

/**
 * Used again each time. This runs several times a second, and new ones would be some 50 MB a second: Safari cleans those up
 * late, and an iPhone closes a page that needs too much.
 */
const room = () => new Float32Array(SIDE * SIDE);
const [LEVEL_A, LEVEL_B, MOVED, TONED] = [room(), room(), room(), room()];
const [ROW_LEAST, ROW_MOST] = [room(), room()];
const THEN = { least: room(), most: room() };
const HERE = { least: room(), most: room() };
const SUMS = new Float64Array((SIDE + 1) * (SIDE + 1));

/** The mean of the squares of 2r + 1 dots around each dot. */
function blur(of: Grey, r: number): Grey {
  // Sums from the corner: then each square takes the same few steps, however large it is.
  const w = SIDE + 1;
  // The first row and column stay 0.
  const sums = SUMS;
  for (let y = 0; y < SIDE; y++) {
    let line = 0;
    for (let x = 0; x < SIDE; x++) {
      line += of[y * SIDE + x]!;
      sums[(y + 1) * w + x + 1] = sums[y * w + x + 1]! + line;
    }
  }
  const out = new Float32Array(SIDE * SIDE);
  for (let y = 0; y < SIDE; y++) {
    const [top, bottom] = [Math.max(0, y - r) * w, Math.min(SIDE, y + r + 1) * w];
    const high = (bottom - top) / w;
    for (let x = 0; x < SIDE; x++) {
      const left = x > r ? x - r : 0;
      const right = x + r + 1 < SIDE ? x + r + 1 : SIDE;
      const sum = sums[bottom + right]! - sums[top + right]! - sums[bottom + left]! + sums[top + left]!;
      out[y * SIDE + x] = sum / (high * (right - left));
    }
  }
  return out;
}

/** The darkest and the lightest of the nine dots around each. */
function around(of: Grey, to: { least: Grey; most: Grey }): { least: Grey; most: Grey } {
  const pass = (low: Grey, high: Grey, step: number, { least, most }: { least: Grey; most: Grey }) => {
    // The dots at the edge are wall, and aren't compared.
    for (let i = step; i < low.length - step; i++) {
      // Without a choice in it, that is three times as fast: in noise nobody can guess which way it goes.
      least[i] = Math.min(low[i - step]!, low[i]!, low[i + step]!);
      most[i] = Math.max(high[i - step]!, high[i]!, high[i + step]!);
    }
    return { least, most };
  };
  const rows = pass(of, of, 1, { least: ROW_LEAST, most: ROW_MOST });
  return pass(rows.least, rows.most, SIDE, to);
}

/** Where `b` has to go to lie on `a`, or null when it isn't near. */
function shiftTo(a: Grey, b: Grey): { dx: number; dy: number } | null {
  const edge = 2 * MOST_SHIFT;
  const apart = (dx: number, dy: number) => {
    let sum = 0;
    for (let y = edge; y < SIDE - edge; y += 3)
      for (let x = edge; x < SIDE - edge; x += 3) {
        const i = y * SIDE + x;
        if (!INSIDE[i]) continue;
        // A dart or a hand counts only so much, or it would pull the whole picture along.
        const d = a[i]! - b[i - dy * SIDE - dx]!;
        sum += d > 30 || d < -30 ? 30 : d < 0 ? -d : d;
      }
    // The same place wins when it makes no difference, as on a wall without anything on it.
    return sum * (1 + 0.002 * (Math.abs(dx) + Math.abs(dy)));
  };
  let best = { dx: 0, dy: 0, sum: apart(0, 0) };
  const look = (around: { dx: number; dy: number }, far: number, step: number) => {
    for (let dy = around.dy - far; dy <= around.dy + far; dy += step)
      for (let dx = around.dx - far; dx <= around.dx + far; dx += step) {
        const sum = apart(dx, dy);
        if (sum < best.sum) best = { dx, dy, sum };
      }
  };
  look({ dx: 0, dy: 0 }, MOST_SHIFT + 2, 2);
  look(best, 1, 1);
  return Math.max(Math.abs(best.dx), Math.abs(best.dy)) <= MOST_SHIFT ? best : null;
}

function moved(of: Grey, { dx, dy }: { dx: number; dy: number }): Grey {
  if (dx === 0 && dy === 0) return of;
  const clamp = (n: number) => Math.min(SIDE - 1, Math.max(0, n));
  const out = MOVED;
  for (let y = 0; y < SIDE; y++)
    for (let x = 0; x < SIDE; x++) out[y * SIDE + x] = of[clamp(y - dy) * SIDE + clamp(x - dx)]!;
  return out;
}

/** What changed, in the dots of `now`. Null when the phone or the board isn't where it was: then nothing can be said. */
export function changes(now: Grey, before: Grey): { patches: Patch[]; isOther: Uint8Array } | null {
  const shift = shiftTo(now, levelled(before, now, LEVEL_A));
  if (!shift) return null;
  const was = levelled(toned(moved(before, shift), now), now, LEVEL_B);
  const [then, here] = [around(was, THEN), around(now, HERE)];
  const isOther = new Uint8Array(SIDE * SIDE);
  for (let i = 0; i < isOther.length; i++) {
    if (!INSIDE[i]) continue;
    // Both ways: something thin that went isn't in `now`, and something thin that came wasn't in `before`.
    const [n, w] = [now[i]!, was[i]!];
    const came = then.least[i]! - n > APART || n - then.most[i]! > APART;
    if (came || here.least[i]! - w > APART || w - here.most[i]! > APART) isOther[i] = 1;
  }
  return { patches: together(isOther), isOther };
}

const STEP = 8;
/**
 * `of` with the greys of `to`. A phone makes its whole picture lighter or darker by itself, and not the dark places as much
 * as the light ones. What most dots of a grey became says how: a dart is never most of them.
 */
function toned(of: Grey, to: Grey): Grey {
  // For each few greys how often they became so much lighter or darker.
  const often = new Uint16Array((256 / STEP) * 512);
  const all = new Uint16Array(256 / STEP);
  for (let i = 0; i < of.length; i += 3) {
    if (!INSIDE[i]) continue;
    const n = Math.min(255, of[i]!) >> 3;
    often[n * 512 + 256 + Math.round(to[i]! - of[i]!)]!++;
    all[n]!++;
  }
  const known = Array.from(all).flatMap((count, n) => {
    if (count < 30) return [];
    let by = 0;
    for (let sum = 0; by < 512 && (sum += often[n * 512 + by]!) * 2 < count;) by++;
    return [{ at: (n + 0.5) * STEP, by: by - 256 }];
  });
  if (known.length === 0) return of;
  const by = Float32Array.from({ length: 256 }, (_, grey) => {
    const after = known.findIndex((k) => k.at >= grey);
    if (after === 0) return known[0]!.by;
    if (after < 0) return known.at(-1)!.by;
    const [a, b] = [known[after - 1]!, known[after]!];
    return a.by + ((b.by - a.by) * (grey - a.at)) / (b.at - a.at);
  });
  const out = TONED;
  for (let i = 0; i < out.length; i++) out[i] = of[i]! + by[Math.max(0, Math.min(255, of[i]! | 0))]!;
  return out;
}

/** Each still picture is compared a few times. Not what is only worked with here: that changes. */
const lights = new WeakMap<Grey, Grey>();
function lightOf(of: Grey): Grey {
  if (of === MOVED || of === TONED) return blur(of, LIGHT);
  let light = lights.get(of);
  if (!light) lights.set(of, (light = blur(of, LIGHT)));
  return light;
}
/** `of` in the light of `to`, compared over places wider than a dart. */
function levelled(of: Grey, to: Grey, out: Grey): Grey {
  const [a, b] = [lightOf(of), lightOf(to)];
  for (let i = 0; i < out.length; i++) out[i] = (of[i]! * (b[i]! + 8)) / (a[i]! + 8);
  return out;
}

function together(isOther: Uint8Array): Patch[] {
  const seen = new Uint8Array(isOther.length);
  const out: Patch[] = [];
  for (let first = 0; first < isOther.length; first++) {
    if (!isOther[first] || seen[first]) continue;
    const patch = [first];
    seen[first] = 1;
    for (let n = 0; n < patch.length; n++) {
      const [x, y] = [patch[n]! % SIDE, Math.floor(patch[n]! / SIDE)];
      for (let j = Math.max(0, y - 1); j <= Math.min(SIDE - 1, y + 1); j++)
        for (let i = Math.max(0, x - 1); i <= Math.min(SIDE - 1, x + 1); i++) {
          const at = j * SIDE + i;
          if (!isOther[at] || seen[at]) continue;
          seen[at] = 1;
          patch.push(at);
        }
    }
    if (patch.length >= SMALLEST) out.push(patch);
  }
  return out;
}

export const sizeOf = (patches: Patch[]): number => patches.reduce((sum, p) => sum + p.length, 0);

/** For what moves it's enough to compare blocks of so many dots. */
const BLOCK = 4;
const MOVES = 12;
/** Which part of the board moves between two pictures just after each other, from 0 to 1. */
export function movement(now: Grey, before: Grey): number {
  let count = 0;
  for (let y = 0; y < SIDE; y += BLOCK)
    for (let x = 0; x < SIDE; x += BLOCK) {
      if (!INSIDE[(y + BLOCK / 2) * SIDE + x + BLOCK / 2]) continue;
      let sum = 0;
      for (let j = 0; j < BLOCK; j++)
        for (let i = 0; i < BLOCK; i++) {
          const at = (y + j) * SIDE + x + i;
          sum += now[at]! - before[at]!;
        }
      if (Math.abs(sum) > MOVES * BLOCK * BLOCK) count++;
    }
  return (count * BLOCK * BLOCK) / ALL_INSIDE;
}

export function meanOf(pictures: readonly Grey[]): Grey {
  const out = new Float32Array(SIDE * SIDE);
  for (const p of pictures) for (let i = 0; i < out.length; i++) out[i]! += p[i]! / pictures.length;
  return out;
}
