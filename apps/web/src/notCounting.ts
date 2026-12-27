import type { CameraStatus, Member } from "@knurl/protocol";
import { countsTurn, useAfter } from "./counting";

/** So long no camera counts before the TV and the remote say it, and longer when somebody may be putting the phone straight. */
const NOTHING_COUNTS_MS = { usual: 5000, doubtsTwenty: 10_000 };
/** After a Next a camera that waited for that gets going. */
const NEW_TURN_MS = 2000;

/** Which status to show for a camera (see useShownCameras). */
type Shown = (m: Member) => CameraStatus | undefined;

/**
 * Whether a camera is there that would count, and none does: it is loading, hasn't seen an empty board since it started, or
 * isn't sure where the 20 is. One that can't see the board has its own text.
 */
export const noneCounts = (members: readonly Member[], shown: Shown, turn: number): boolean =>
  members.some((m) => m.camera && shown(m) === "starting") && !countsTurn(members, shown, turn);

/**
 * The same, once people have to know. `place`: the game and the turn, or null when darts don't count anyway: without a
 * game, or on a test evening. Next solves it, except when the camera isn't sure of the 20: then it is back in each turn.
 */
export function useNoneCounts(
  members: readonly Member[],
  shown: Shown,
  place: { game: string; turn: number } | null,
): boolean {
  const none = place !== null && noneCounts(members, shown, place.turn);
  const why = members.some((m) => m.camera?.doubtsTwenty) ? "doubtsTwenty" : "usual";
  const isLong = useAfter(none ? `${place.game} ${why}` : null, NOTHING_COUNTS_MS[why]);
  const hasBegun = useAfter(place && `${place.game} ${place.turn}`, NEW_TURN_MS);
  return isLong && hasBegun;
}

/**
 * Whether a camera asks about something in the board that should be out, and no other one counts this turn. Otherwise that
 * one counts the darts, and nobody has to do anything now.
 */
export const asksAboutBoard = (members: readonly Member[], shown: Shown, turn: number): boolean => {
  const others = members.filter((m) => m.camera?.asksEmpty !== true);
  return others.length < members.length && !countsTurn(others, shown, turn);
};

/** So long another camera counts and this one doesn't. It is for whoever put the phone there, and nobody has to hurry. */
const SOME_COUNT_MS = 30_000;

/** Whether there is a camera that doesn't count beside one that does, for a while now. `place`: see useNoneCounts. */
export function useSomeDontCount(
  members: readonly Member[],
  shown: Shown,
  place: { game: string; turn: number } | null,
): boolean {
  const some = members.some((m) => m.camera && shown(m) === "starting");
  return useAfter(place && some && countsTurn(members, shown, place.turn) ? place.game : null, SOME_COUNT_MS);
}

/** So long a whole turn can stay in the board: people often look at their darts for a while. */
export const TURN_STAYS_MS = 30_000;

/** What people do in this turn, on the TV. `darts`: how many it has in the score. */
export const tapOnTv = (darts: number, hasRemote: boolean): string => {
  if (darts === 0) return hasRemote ? "Tap this turn, then press Next" : "Tap this turn on the phone";
  return hasRemote ? "Tap the rest, then press Next" : "Finish this turn on the phone";
};

/** The same on a remote. */
export const tapOnRemote = (darts: number, totalMode: boolean): string => {
  if (darts > 0) return "The camera isn't counting this turn. Tap the rest, then press Next player.";
  return `The camera isn't counting yet. ${totalMode ? "Enter the visit's score." : "Tap this turn, then press Next player."}`;
};
