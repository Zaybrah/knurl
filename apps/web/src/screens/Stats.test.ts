import { describe, expect, it } from "vitest";
import { hasStats } from "./Stats";

describe("whether a player has statistics", () => {
  it("also when all games were against the computer, which aren't in `games`", () => {
    expect(hasStats({ games: 0, x01: { games: 2 } })).toBe(true);
    expect(hasStats({ games: 1, x01: { games: 0 } })).toBe(true);
    expect(hasStats({ games: 1, x01: null })).toBe(true);
    expect(hasStats({ games: 0, x01: { games: 0 } })).toBe(false);
    expect(hasStats({ games: 0, x01: null })).toBe(false);
  });
});
