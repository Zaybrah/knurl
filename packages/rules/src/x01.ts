import { suggestCheckout, isValidFinish } from "./checkout";
import type { Scorer } from "./engine";
import { isDouble, segmentValue } from "./segment";
import type { X01Config } from "./types";

export function x01Scorer(config: X01Config) {
  const n = config.players.length;
  const remaining = Array<number>(n).fill(config.startScore);
  const opened = Array<boolean>(n).fill(config.inMode === "straight");
  let turnStart = 0;
  let turnOpened = false;
  const scorer: Scorer = {
    startTurn(p) {
      turnStart = remaining[p]!;
      turnOpened = opened[p]!;
    },
    dart(p, d) {
      const before = remaining[p]!;
      if (!opened[p] && isDouble(d.segment)) opened[p] = true;
      const points = opened[p] ? segmentValue(d.segment) : 0;
      const after = before - points;
      const minLeft = config.outMode === "straight" ? 0 : 2;
      if (after < 0 || (after > 0 && after < minLeft) || (after === 0 && !isValidFinish(d.segment, config.outMode))) {
        return { points, marks: 0, remainingBefore: before, outcome: "bust" };
      }
      remaining[p] = after;
      return { points, marks: 0, remainingBefore: before, outcome: after === 0 ? "win" : "ok" };
    },
    endTurn(p, bust) {
      if (bust) {
        remaining[p] = turnStart;
        opened[p] = turnOpened;
      }
      return turnStart - remaining[p]!;
    },
  };
  return {
    scorer,
    remaining,
    opened,
    checkoutFor: (p: number, dartsLeft: number) =>
      opened[p] && dartsLeft > 0 ? suggestCheckout(remaining[p]!, dartsLeft, config.outMode) : null,
  };
}
