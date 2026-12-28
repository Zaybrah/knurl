/** As many characters as the server takes. */
export const MAX_BOARD_NAME = 20;

/** What this home's board is called at first: after who played here last. */
export function boardNameFor(player: string | undefined): string {
  const name = player && `${player.trim()}'s board`;
  return name && name.length <= MAX_BOARD_NAME ? name : "Our board";
}
