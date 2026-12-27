export const MIN_COMPUTER_AVERAGE = 20;
export const MAX_COMPUTER_AVERAGE = 100;

/** `values`: one for an average of 20, 25, 30 and so on up to 100. In between it is on the line from one to the next. */
export function atLevel(values: readonly number[], average: number): number {
  const at = (Math.min(MAX_COMPUTER_AVERAGE, Math.max(MIN_COMPUTER_AVERAGE, average)) - MIN_COMPUTER_AVERAGE) / 5;
  const i = Math.min(values.length - 2, Math.floor(at));
  return values[i]! + (at - i) * (values[i + 1]! - values[i]!);
}
