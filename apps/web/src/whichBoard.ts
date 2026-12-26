import type { BoardChoice } from "@knurl/detector-onnx";
import type { DetectorEvent } from "@knurl/protocol/detector";

/**
 * Which board the camera may take. Another one can hang beside it, and its darts would count for this game. Without a
 * game people are still aiming the phone. During one, the board that it was sure of as the game began, or has become sure
 * of since, is ours: only a person can say that it is somewhere else now. That holds for the next game as well, also when
 * it follows another board by then. Until a dart of it has counted, it can still turn out that the page took the wrong one
 * before that. `isSure`: it is sure of the board that it saw last (see Twenty).
 */
export function whichBoard(turn: () => string | false | null, isSure: () => boolean) {
  /** From the first game in which it is, until the camera starts again. */
  let sure = false;
  let counted = false;
  return {
    now: (): BoardChoice => {
      if (typeof turn() !== "string") {
        counted = false;
        return "any";
      }
      sure ||= isSure();
      return counted ? "ours" : sure ? "sure" : "known";
    },
    /** `counts`: it is for the game, and not from before the camera started (see EmptyFirst). */
    event: (e: DetectorEvent, counts: boolean): void => {
      // Not when it begins again after a doubt: then it is still the same board, or the one that a person chose.
      if (e.type === "status" && e.status === "starting" && !e.again) sure = counted = false;
      else if (e.type === "dart" && counts) counted = true;
    },
  };
}
