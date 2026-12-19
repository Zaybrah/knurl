import { describe, expect, it } from "vitest";
import { gameState, playerStats, throwDart } from "./index";
import { cricket, play, x01 } from "./test-helpers";

describe("player stats", () => {
  it("computes averages, tons and checkouts for X01", () => {
    const log = play(x01(), "T20 T20 T20 | S1 S1 S1 | T20 T20 T20 | S5 S5 S5 | T20 T19 D12");
    const [a, b] = playerStats(gameState(log));
    expect(a!.darts).toBe(9);
    expect(a!.points).toBe(501);
    expect(a!.threeDartAverage).toBe(167);
    expect(a!.firstNineAverage).toBe(167);
    expect(a!.highestTurn).toBe(180);
    expect(a!.tons).toBe(3);
    expect(a!.maxes).toBe(2);
    expect(a!.checkoutAttempts).toBe(1); // only the D12 was thrown at a one-dart finish (24)
    expect(a!.checkouts).toBe(1);
    expect(a!.checkoutRate).toBe(1);
    expect(b!.threeDartAverage).toBe(9);
    expect(b!.checkoutRate).toBeNull();
  });

  it("counts darts thrown at one-dart finishes as checkout attempts", () => {
    // 40 (attempt) -> 20 (attempt) -> 10 (attempt) -> 5 | 5 is not a one-dart finish -> 4 (attempt, wins)
    const log = play(x01(["A"], { startScore: 40 }), "S20 D5 S5 | S1 D2");
    const [a] = playerStats(gameState(log));
    expect(a!.checkoutAttempts).toBe(4);
    expect(a!.checkouts).toBe(1);
    expect(a!.checkoutRate).toBe(0.25);
    expect(a!.points).toBe(40);
  });

  it("scores busted turns as zero", () => {
    const [a] = playerStats(gameState(play(x01(["A"], { startScore: 40 }), "S20 T20")));
    expect(a!.points).toBe(0);
    expect(a!.darts).toBe(2);
  });

  it("collects heatmap points and segment counts, skipping filled-in misses", () => {
    let log = play(x01(), "");
    log = throwDart(log, { segment: "T20", x: 1, y: -102 });
    log = play(log, "S5 |");
    const [a] = playerStats(gameState(log));
    expect(a!.heat).toEqual([{ x: 1, y: -102, segment: "T20" }]);
    expect(a!.segments).toEqual({ T20: 1, S5: 1 });
    expect(a!.darts).toBe(3);
  });

  it("reports cut-throat Cricket points as they stand on the scoreboard", () => {
    const state = gameState(play(cricket(["A", "B"], "cutthroat"), "T20 T20"));
    expect(state.kind === "cricket" && state.points).toEqual([0, 60]);
    const [a, b] = playerStats(state);
    expect(a!.points).toBe(0);
    expect(b!.points).toBe(60);
    expect(a!.highestTurn).toBe(6); // marks in the turn, not points given away
    expect(a!.marks).toBe(6);
  });

  it("computes marks per round for Cricket", () => {
    const log = play(cricket(), "T20 S19 MISS | S1 |");
    const [a] = playerStats(gameState(log));
    expect(a!.marksPerRound).toBe(4);
    expect(a!.threeDartAverage).toBe(0);
  });
});
