import { describe, expect, it } from "vitest";
import { playersText, recentPlayers, resultText } from "./roomGames";

describe("past games", () => {
  it("offers recent players most recent first, once each, without default names", () => {
    const games = [
      { players: ["Ann", "Player 2"] },
      { players: ["bob", "ANN"] },
      { players: [" Cara ", "Bob", "Dirk"] },
    ];
    expect(recentPlayers(games)).toEqual(["Ann", "bob", "Cara", "Dirk"]);
    expect(recentPlayers(games, 2)).toEqual(["Ann", "bob"]);
    expect(recentPlayers([])).toEqual([]);
  });

  it("says how a game ended", () => {
    const base = { players: ["Ann", "Bob"], legsWon: [1, 0], config: { legs: 1 } } as const;
    expect(resultText({ ...base, status: "finished", winner: 0 } as never)).toBe("Ann won");
    expect(resultText({ ...base, status: "active", winner: null } as never)).toBe("In progress");
    expect(resultText({ ...base, status: "abandoned", winner: null } as never)).toBe("Abandoned");
    expect(
      resultText({
        players: ["Ann", "Bob"],
        legsWon: [1, 3],
        config: { legs: 3 },
        status: "finished",
        winner: 1,
      } as never),
    ).toBe("Bob won 3–1");
    expect(
      resultText({
        players: ["Ann", "Bob", "Cy"],
        legsWon: [1, 0, 0],
        config: { legs: 1 },
        status: "finished",
        winner: 0,
        tie: { players: [0, 2], score: 85 },
      } as never),
    ).toBe("Ann and Cy tied on 85");
    expect(
      resultText({ players: ["Ann"], legsWon: [1], config: { legs: 1 }, status: "finished", winner: 0 } as never),
    ).toBe("Finished");
  });

  it("names the players", () => {
    expect(playersText(["Ann"])).toBe("Ann");
    expect(playersText(["Ann", "Bob"])).toBe("Ann vs Bob");
    expect(playersText(["Ann", "Bob", "Cara"])).toBe("Ann, Bob and Cara");
  });
});
