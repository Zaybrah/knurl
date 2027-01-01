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

  it("doesn't offer the computer as a person, but does offer a person with such a name", () => {
    const x01 = { kind: "x01", startScore: 501, inMode: "straight", outMode: "double" } as const;
    const players = ["Ann", "Computer 40"];
    const against = { players, config: { ...x01, players, computer: { player: 1, average: 40 } } };
    expect(recentPlayers([against])).toEqual(["Ann"]);
    expect(recentPlayers([against, { players, config: { ...x01, players } }])).toEqual(["Ann", "Computer 40"]);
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

  it("names no winner in weakest doubles, and no score of 0 in 121", () => {
    const config = { kind: "practice", players: ["Ann", "Bob"], legs: 1 };
    const base = { players: ["Ann", "Bob"], legsWon: [1, 0], status: "finished", winner: 0 };
    expect(resultText({ ...base, config: { ...config, game: "doubles" } } as never)).toBe("Finished");
    expect(resultText({ ...base, config: { ...config, game: "121" } } as never)).toBe("Ann won");
    const tie = { players: [0, 1], score: 0 };
    expect(resultText({ ...base, tie, config: { ...config, game: "121" } } as never)).toBe("No finish");
  });

  it("names the players", () => {
    expect(playersText(["Ann"])).toBe("Ann");
    expect(playersText(["Ann", "Bob"])).toBe("Ann vs Bob");
    expect(playersText(["Ann", "Bob", "Cara"])).toBe("Ann, Bob and Cara");
  });
});
