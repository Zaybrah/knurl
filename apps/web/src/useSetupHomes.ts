import type { SetupHomes } from "./components/GameSetup";
import { useAfter } from "./counting";
import { OFFLINE_MS, onlyScreens } from "./homes";
import type { RoomConnection } from "./useRoom";

/**
 * What the setup of a game has to know in the room of a match. Its warnings move the buttons, so a phone that drops out for
 * a moment may not bring them up. `isOffline`: the other home, for longer than that.
 */
export function useSetupHomes(
  { boards, board, members }: Pick<RoomConnection, "boards" | "board" | "members">,
  isOffline: boolean,
): SetupHomes | undefined {
  const keyOf = (b: number) => (boards && onlyScreens(members, b) ? `${b}` : null);
  const cant = [useAfter(keyOf(1), OFFLINE_MS), useAfter(keyOf(2), OFFLINE_MS)];
  if (!boards || board === undefined) return undefined;
  return { boards, here: board, isOffline, cantEnter: [1, 2].filter((b) => cant[b - 1]) };
}
