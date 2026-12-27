import { gameState, newGame, takeout, throwDart, type CricketState, type GameLog, type Segment } from "@knurl/rules";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { computersTurn } from "../computersTurn";
import { CricketStage } from "./Scoreboard";

const start = (...players: string[]): GameLog =>
  newGame({
    ...{ kind: "cricket", players, mode: "standard", legs: 1 },
    computer: { player: players.indexOf("Computer 40"), average: 40 },
  });
const darts = (log: GameLog, ...segments: Segment[]) => segments.reduce((g, segment) => throwDart(g, { segment }), log);
const html = (log: GameLog, { news = null, waits = null }: { news?: string | null; waits?: number | null } = {}) => {
  const game = gameState(log) as CricketState;
  return renderToStaticMarkup(<CricketStage game={game} news={news} computer={computersTurn(game, waits)} />);
};
/** What stands behind "Points" with two players, and whether it stands out. */
const line = (...of: Parameters<typeof html>) => {
  const [, brass, text] = /Points · <span( class="brass")?>([^<]*)</.exec(html(...of))!;
  return brass ? `${text} (brass)` : text;
};

it("with two players says behind the points who is next after the computer's darts, never to take those out", () => {
  const log = start("Ann", "Computer 40");
  expect(line(log)).toBe("Dart 1 of 3");
  expect(line(darts(log, "S20", "S20", "S20"))).toBe("Take the darts out");
  const its = takeout(log);
  expect(line(its)).toBe("Dart 1 of 3");
  expect(line(darts(its, "T20", "S7"))).toBe("Dart 3 of 3");
  const done = darts(its, "T20", "S7", "S3");
  expect(line(done)).toBe("Next: Ann");
  expect(html(done)).not.toContain("Take the darts out");
  // Those of the person before it.
  expect(line(its, { waits: 1 })).toBe("Take the darts out");
});

it("with two players only what the cameras ask stands out", () => {
  const log = start("Ann", "Computer 40");
  const news = "Check the darts first";
  expect(line(log, { news })).toBe("Check the darts first (brass)");
  // The computer waits for the darts: that goes first, as in X01.
  expect(line(takeout(log), { news, waits: 1 })).toBe("Take the darts out");
});

it("with three players says it beside the name, as in X01", () => {
  const its = takeout(start("Ann", "Computer 40", "Bob"));
  const state = /<span class="(tv-state[^"]*)">([^<]*)</;
  expect(state.exec(html(its))!.slice(1)).toEqual(["tv-state", "Dart 1 of 3"]);
  const done = darts(its, "T20", "S7", "S3");
  expect(state.exec(html(done))!.slice(1)).toEqual(["tv-state is-next", "Next: Bob"]);
});
