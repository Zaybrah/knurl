/** Between which two shares the real one is. */
export interface Margin {
  from: number;
  to: number;
}

/** Two-sided 95%. */
const Z = 1.96;

/** Wilson's 95% interval for `right` of `of`. It also holds for few turns, and for none or all of them right. */
export function margin(right: number, of: number): Margin {
  if (of === 0) return { from: 0, to: 1 };
  const p = right / of;
  const z2 = (Z * Z) / of;
  const middle = (p + z2 / 2) / (1 + z2);
  const half = (Z * Math.sqrt((p * (1 - p)) / of + z2 / (4 * of))) / (1 + z2);
  // Rounding can put none right a hair above 0, or all right a hair below 1.
  return { from: right === 0 ? 0 : middle - half, to: right === of ? 1 : middle + half };
}

/**
 * How often two equally good models would differ at least this much (McNemar's exact test). `a` and `b`: in how many turns
 * only the first was right, and only the second. Turns that both have right or wrong say nothing about the difference.
 */
export function chanceOf(a: number, b: number): number {
  const n = a + b;
  let logTerm = -n * Math.log(2);
  let sum = 0;
  for (let i = 0; i <= Math.min(a, b); i++) {
    sum += Math.exp(logTerm);
    logTerm += Math.log((n - i) / (i + 1));
  }
  return Math.min(1, 2 * sum);
}
