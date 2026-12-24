import { CLOCK_TARGETS, gameState, type ClockState, type GameLog } from "@knurl/rules";
import { expect, it } from "vitest";
import { practiceLabel, practiceNote, practiceRow, practiceValue } from "./practice";

/** Everyone has hit the first `hit` targets. */
function clock(mode: "any" | "doubles" | "trebles", hit: number): ClockState {
  const game = gameState({
    config: { kind: "clock", players: ["Ann", "Bob"], mode },
    turns: [[]],
  } as unknown as GameLog);
  return { ...(game as ClockState), next: [hit, hit] };
}

it("keeps a compact row of Around the Clock to one line at the bull, and says it in full elsewhere", () => {
  const last = CLOCK_TARGETS.length - 1;
  for (const mode of ["doubles", "trebles"] as const) {
    expect(practiceRow(clock(mode, last), 1)).toEqual({ value: "DB", note: "20 of 21 hit" });
    expect([practiceValue(clock(mode, last), 1), practiceNote(clock(mode, last), 1)]).toEqual([
      "Bull",
      "Double bull, 20 of 21 hit",
    ]);
    expect(practiceLabel(clock(mode, last), 1)).toBe("Bob, aim at Double bull, 20 of 21 hit");
  }
  expect(practiceRow(clock("any", last), 1)).toEqual({ value: "Bull", note: "20 of 21 hit" });
  expect(practiceRow(clock("trebles", 6), 1)).toEqual({ value: "T7", note: "6 of 21 hit" });
});
