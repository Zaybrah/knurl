import type { BoardChoice } from "@knurl/detector-onnx";
import type { DetectorEvent } from "@knurl/protocol/detector";

/**
 * Which board the camera may take. Another one can hang beside it, and its darts would count for this game. Without a
 * game people are still aiming the phone. During one it keeps to the board that it knows, and once a dart of it has
 * counted, that is surely the one they play on.
 */
export function whichBoard(turn: () => string | false | null) {
  let counted = false;
  return {
    now: (): BoardChoice => {
      if (typeof turn() !== "string") {
        counted = false;
        return "any";
      }
      return counted ? "ours" : "known";
    },
    /** `counts`: it is for the game, and not from before the camera started (see EmptyFirst). */
    event: (e: DetectorEvent, counts: boolean): void => {
      // Not when it begins again after a doubt: then it is still the same board, or the one that a person chose.
      if (e.type === "status" && e.status === "starting" && !e.again) counted = false;
      else if (e.type === "dart" && counts) counted = true;
    },
  };
}
