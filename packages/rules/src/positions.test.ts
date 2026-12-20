import { describe, expect, it } from "vitest";
import { correctDart, gameState, newGame, playerStats, roundPosition, throwDart } from "./index";
import { x01 } from "./test-helpers";

describe("stored board positions", () => {
  it("rounds positions to 0.1 mm when a dart is stored, and keeps the segment the scorer sent", () => {
    // A camera reports a full-precision point; its segment was decided from that exact point.
    let log = throwDart(newGame(x01()), { segment: "S20", x: 1.23456789, y: -170.98765 });
    expect(log.turns[0]![0]).toEqual({ segment: "S20", x: 1.2, y: -171 });
    log = correctDart(log, 0, 0, { segment: "T19", x: -28.04999, y: 99.95001 });
    expect(log.turns[0]![0]).toEqual({ segment: "T19", x: -28, y: 100 });
    // Scoring comes from the segment, never from the stored point.
    expect(gameState(log).turns[0]!.darts[0]!.points).toBe(57);
  });

  it("moves a point by at most 0.05 mm per axis, so heatmaps look the same", () => {
    for (const v of [0, 0.05, -0.05, 12.34, -12.36, 170.149999, -225.55]) {
      expect(Math.abs(roundPosition(v) - v)).toBeLessThanOrEqual(0.05 + 1e-9);
      // Short in JSON: at most one decimal.
      expect(String(roundPosition(v))).toMatch(/^-?\d+(\.\d)?$/);
    }
    const log = throwDart(newGame(x01()), { segment: "D20", x: 0.0412, y: -166.666 });
    expect(playerStats(gameState(log))[0]!.heat).toEqual([{ x: 0, y: -166.7, segment: "D20" }]);
  });
});
