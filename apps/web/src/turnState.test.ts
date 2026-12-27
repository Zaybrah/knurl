import { gameState, newGame, takeout, throwDart, type GameLog, type Segment } from "@knurl/rules";
import { expect, it } from "vitest";
import { computersTurn } from "./computersTurn";
import { matchState } from "./turnState";

const start = (startScore = 501, players = ["Ann", "Computer", "Bob"]): GameLog =>
  newGame({
    ...{ kind: "x01", players, startScore, inMode: "straight", outMode: "double", legs: 1 },
    computer: { player: players.indexOf("Computer"), average: 40 },
  });
const darts = (log: GameLog, ...segments: Segment[]) => segments.reduce((g, segment) => throwDart(g, { segment }), log);
const says = (log: GameLog, news: string | null = null, waits: number | null = null) => {
  const game = gameState(log);
  const { text, is } = matchState(game, news, computersTurn(game, waits));
  return is ? `${text} (${is})` : text;
};

it("says what to do in a person's turn, and what the cameras ask before that", () => {
  const log = start();
  expect(says(log)).toBe("Dart 1 of 3");
  expect(says(darts(log, "S20", "S5"))).toBe("Dart 3 of 3");
  expect(says(darts(log, "S20", "S5", "S1"))).toBe("Take the darts out");
  expect(says(darts(log, "S20", "S5", "S1"), "Check the darts first")).toBe("Check the darts first");
  expect(says(darts(start(20), "T20"))).toBe("Bust (bad)");
  expect(says(darts(start(20), "T20"), "Darts out? Press Next")).toBe("Darts out? Press Next");
});

it("says who is next after the computer's darts, and never to take those out", () => {
  const its = takeout(start());
  expect(says(its)).toBe("Dart 1 of 3");
  expect(says(darts(its, "T19", "S7"))).toBe("Dart 3 of 3");
  expect(says(darts(its, "T19", "S7", "S3"))).toBe("Next: Bob (next)");
  // The last one in the row: the first player is next.
  expect(says(darts(takeout(start(501, ["Ann", "Computer"])), "S1", "S1", "S1"))).toBe("Next: Ann (next)");
  expect(says(darts(takeout(start(20)), "T20"))).toBe("Bust (bad)");
  // Those of the person before it.
  expect(says(its, null, 1)).toBe("Take the darts out");
});

it("doesn't say who is next when nobody can be", () => {
  const visit = [{ segment: "MISS" }, { segment: "MISS" }, { segment: "MISS" }] as const;
  const { config } = start(501, ["Ann", "Computer"]);
  const turns = Array.from({ length: 300 }, () => [...visit]);
  expect(says({ config, turns })).toBe("Leg too long");
  expect(says({ config, turns: turns.slice(0, 298) })).toBe("Next: Ann (next)");
});
