import { fromSnapshot, toSnapshot } from "@knurl/protocol";
import { newGame, takeout, throwDart, windowState, type GameLog, type Segment } from "@knurl/rules";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { LastVisit, lastVisitOf } from "./LastVisit";

const start = (players: string[], computer?: number, startScore = 501): GameLog =>
  newGame({
    ...{ kind: "x01", players, startScore, inMode: "straight", outMode: "straight", legs: 3 },
    ...(computer !== undefined && { computer: { player: computer, average: 40 } }),
  });
/** Each visit's darts. The last visit is still on. */
const play = (log: GameLog, ...visits: Segment[][]) =>
  visits.reduce(
    (game, darts, i) => darts.reduce((g, segment) => throwDart(g, { segment }), i > 0 ? takeout(game) : game),
    log,
  );
/** As a page knows the game. */
const seen = (log: GameLog) => windowState(fromSnapshot(toSnapshot("g", log)));
const last = (log: GameLog) => {
  const visit = lastVisitOf(seen(log));
  return visit && [visit.turn, visit.player, visit.darts[0]!.segment];
};

it("is the turn before this one when nobody plays the computer", () => {
  const log = start(["Ann", "Bob"]);
  expect(last(log)).toBeUndefined();
  expect(last(play(log, ["S20"], []))).toEqual([0, 0, "S20"]);
  expect(last(play(log, ["S20"], ["S5"], ["S1"]))).toEqual([1, 1, "S5"]);
  // Also the one that won the last leg.
  expect(last(play(start(["Ann", "Bob"], undefined, 20), ["S20"], []))).toEqual([0, 0, "S20"]);
});

it("is the last one of a person against the computer, in its turn and after it", () => {
  const log = start(["Ann", "Computer"], 1);
  expect(last(play(log, ["S20"], []))).toEqual([0, 0, "S20"]);
  expect(last(play(log, ["S20"], ["T19", "T19"]))).toEqual([0, 0, "S20"]);
  expect(last(play(log, ["S20"], ["T19"], []))).toEqual([0, 0, "S20"]);
  expect(last(play(log, ["S20"], ["T19"], ["S5"], ["T19"], []))).toEqual([2, 0, "S5"]);
  const first = start(["Computer", "Ann"], 0);
  expect(last(play(first, ["T19"], []))).toBeUndefined();
  // With more people it is whoever threw before the computer.
  const three = start(["Ann", "Computer", "Bob"], 1);
  expect(last(play(three, ["S20"], ["T19"], []))).toEqual([0, 0, "S20"]);
  expect(last(play(three, ["S20"], ["T19"], ["S5"], []))).toEqual([2, 2, "S5"]);
});

it("isn't one of the computer after a leg that it won", () => {
  const log = play(start(["Ann", "Computer"], 1, 40), ["S5"], ["D20"]);
  expect(last(log)).toEqual([0, 0, "S5"]);
  // It throws first in the next leg.
  expect(last(play(takeout(log), []))).toBeUndefined();
  // And after one that Ann won.
  const anns = play(start(["Ann", "Computer"], 1, 40), ["D20"], []);
  expect(last(anns)).toEqual([0, 0, "D20"]);
});

it("says whose visit it is, or that there is none yet", () => {
  const html = (log: GameLog) => {
    const game = seen(log);
    return renderToStaticMarkup(<LastVisit game={game} visit={lastVisitOf(game)} darts={[]} />);
  };
  const log = start(["Ann", "Computer"], 1, 40);
  expect(html(log)).toContain("First visit of the game");
  expect(html(play(log, ["S5"], ["S1"], []))).toContain("Last visit · Ann");
  expect(html(takeout(play(log, ["S5"], ["D20"])))).toContain("First visit of the leg");
});
