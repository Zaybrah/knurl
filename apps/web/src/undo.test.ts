import { fromSnapshot, toSnapshot } from "@knurl/protocol";
import {
  enterVisit,
  gameState,
  generatorFor,
  newGame,
  takeout,
  throwDart,
  undo,
  windowState,
  type GameLog,
  type Segment,
} from "@knurl/rules";
import { expect, it } from "vitest";
import { takenBack } from "./undo";

const start = (players: string[], computer?: number, startScore = 501): GameLog =>
  newGame({
    ...{ kind: "x01", players, startScore, inMode: "straight", outMode: "straight", legs: 3 },
    ...(computer !== undefined && { computer: { player: computer, average: 40 } }),
  });
const darts = (log: GameLog, ...segments: Segment[]) => segments.reduce((g, segment) => throwDart(g, { segment }), log);
const visit = (log: GameLog, ...segments: Segment[]) => takeout(darts(log, ...segments));

/** What the phone says, and whether the server then does exactly that. */
function says(log: GameLog, totals = false) {
  const snapshot = toSnapshot("g", log);
  const back = takenBack(windowState(fromSnapshot(snapshot)), totals, snapshot.legs);
  if (!back) {
    expect(() => undo(log)).toThrow("Nothing to undo");
    return null;
  }
  const now = gameState(undo(log));
  const { players } = log.config;
  if (back.what === "next") {
    expect(players[now.currentPlayer]).toBe(players[back.player]);
    return `Back to ${players[back.player]}`;
  }
  if (back.what === "dart") {
    expect(now.turnIndex).toBe(back.turn.turn);
    expect(now.turns.at(-1)!.darts).toHaveLength(back.turn.darts.length - 1);
    return `Removed ${back.turn.darts.at(-1)!.segment}`;
  }
  expect(now.currentPlayer).toBe(back.turn.player);
  return `Removed ${players[back.turn.player]}'s ${back.turn.entered!.total}${back.withNext ? ", and Next" : ""}`;
}

it("says the same as before without the computer", () => {
  const log = start(["Ann", "Bob"]);
  expect(says(log)).toBeNull();
  expect(says(darts(log, "S20", "S5"))).toBe("Removed S5");
  expect(says(visit(log, "S20"))).toBe("Back to Ann");
  const total = enterVisit(log, { total: 60, darts: 3 });
  expect(says(total, true)).toBe("Removed Ann's 60");
  expect(says(takeout(total), true)).toBe("Removed Ann's 60, and Next");
  expect(says(takeout(total))).toBe("Back to Ann");
  // After a leg.
  expect(says(visit(start(["Ann", "Bob"], undefined, 20), "S20"))).toBe("Back to Ann");
});

it("goes back past the computer, and never says that one of its darts is gone", () => {
  const its = visit(start(["Ann", "Computer"], 1), "S20");
  for (const log of [its, darts(its, "T19"), darts(its, "T19", "S7", "S3"), visit(its, "T19", "S7", "S3")])
    expect(says(log)).toBe("Back to Ann");
  expect(says(darts(visit(its, "T19"), "S5"))).toBe("Removed S5");
  const total = takeout(enterVisit(start(["Ann", "Computer"], 1), { total: 60, darts: 3 }));
  for (const log of [total, darts(total, "T19"), visit(total, "T19")])
    expect(says(log, true)).toBe("Removed Ann's 60, and Next");
  // It threw first.
  expect(says(visit(start(["Computer", "Ann"], 0), "T19"))).toBeNull();
});

it("knows whose turn is back after a leg that the computer won, or that a person won just before it", () => {
  const lost = visit(darts(visit(start(["Ann", "Computer"], 1, 40), "S5"), "D20"));
  expect(says(lost)).toBe("Back to Ann");
  expect(says(visit(lost, "S1"))).toBe("Back to Ann");
  // Bob wins the first leg, and the computer begins the second.
  const three = start(["Ann", "Computer", "Bob"], 1, 40);
  const bobs = visit(visit(visit(three, "S1"), "S1"), "D20");
  expect(gameState(bobs).currentPlayer).toBe(1);
  expect(says(bobs)).toBe("Back to Bob");
  expect(says(visit(bobs, "S1"))).toBe("Back to Bob");
  // The computer wins it, after Ann.
  expect(says(visit(visit(three, "S1"), "D20"))).toBe("Back to Ann");
});

it("offers only what the server does when the computer won a leg in its first turn", () => {
  // It begins and wins at once. Ann hasn't thrown at all.
  const first = visit(start(["Computer", "Ann"], 0, 40), "D20");
  expect(says(first)).toBeNull();
  expect(says(darts(first, "S5"))).toBe("Removed S5");
  expect(says(visit(first, "S5"))).toBe("Back to Ann");

  // Bob wins the first leg, and then the computer wins the second one at once. Bob threw last, not Ann.
  const three = start(["Ann", "Computer", "Bob"], 1, 40);
  const bobs = visit(visit(visit(three, "S1"), "S1"), "D20");
  const its = darts(bobs, "D20");
  expect(gameState(its).legWinner).toBe(1);
  expect(says(its)).toBe("Back to Bob");
  expect(says(takeout(its))).toBe("Back to Bob");
  // Or it wins that first leg after Ann, and the second at once.
  const both = visit(visit(visit(three, "S1"), "D20"), "D20");
  expect(gameState(both).legsWon).toEqual([0, 2, 0]);
  expect(says(both)).toBe("Back to Ann");
});

it("says what the server does at every moment of many games", { timeout: 20_000 }, () => {
  const seen = new Set<string | null>();
  for (let game = 0; game < 300; game++) {
    const r = generatorFor(`undo ${game}`);
    const seats = 2 + Math.floor(r() * 3);
    const computer = Math.floor(r() * seats);
    const players = Array.from({ length: seats }, (_, i) => (i === computer ? "Computer" : `P${i}`));
    let log = start(players, computer, 40);
    for (let step = 0; step < 60 && !gameState(log).finished; step++) {
      const s = gameState(log);
      if (s.turnClosed || r() < 0.2) log = takeout(log);
      else log = darts(log, (["D20", "S5", "S20", "S1"] as const)[Math.floor(r() * 4)]!);
      if (!gameState(log).finished) seen.add(says(log)?.split(" ")[0] ?? null);
    }
  }
  expect([...seen].sort()).toEqual(["Back", "Removed", null].sort());
});
