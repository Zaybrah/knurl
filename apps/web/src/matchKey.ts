/**
 * The key of a board in a match between two homes: whoever has it scores for that board. Each device has its own, and it
 * stays in the browser. Without storage the page has none, and can only watch.
 */
const name = (room: string) => `knurl.key.${room.toUpperCase()}`;

export function matchKey(room: string): string | undefined {
  try {
    return localStorage.getItem(name(room)) ?? undefined;
  } catch {
    return undefined;
  }
}
