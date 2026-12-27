import { newGame, gameState, takeout, throwDart, type GameLog } from "@knurl/rules";
import { expect, it } from "vitest";
import { cameraSays, computersTurn, DOUBLE_TAP_MS, doubleTap, remoteSays } from "./computersTurn";

const start = (startScore = 501, legs = 1): GameLog =>
  newGame({
    ...{ kind: "x01", players: ["Ann", "Computer 40"], startScore, inMode: "straight", outMode: "straight", legs },
    computer: { player: 1, average: 40 },
  });
const now = (log: GameLog, waitsForDarts: number | null = null) => computersTurn(gameState(log), waitsForDarts);

it("says what the computer does, only when it is up", () => {
  expect(computersTurn(null, null)).toBeNull();
  expect(now(start())).toBeNull();
  const itsTurn = takeout(start());
  expect(now(itsTurn)).toBe("throws");
  expect(now(itsTurn, 1)).toBe("waits");
  // Of a turn that is over by now.
  expect(now(itsTurn, 3)).toBe("throws");
  expect(now(takeout(itsTurn))).toBeNull();
});

it("tells a leg that it won from one that a person won, and from the end of the match", () => {
  const itsLeg = throwDart(takeout(start(2, 2)), { segment: "D1" });
  expect(now(itsLeg)).toBe("won");
  expect(now(throwDart(start(2, 2), { segment: "D1" }))).toBeNull();
  // After that leg the other one starts.
  expect(now(takeout(itsLeg))).toBe("throws");
  expect(now(throwDart(takeout(start(2)), { segment: "D1" }))).toBeNull();
});

it("does nothing for 0.7 seconds after Next leg", () => {
  let at = 5000;
  const tap = doubleTap(() => at);
  expect(tap.isOver()).toBe(true);
  tap.begins();
  expect(DOUBLE_TAP_MS).toBe(700);
  at += 699;
  expect(tap.isOver()).toBe(false);
  at += 1;
  expect(tap.isOver()).toBe(true);
});

/** Ann first, or the computer, and nobody ever hits anything. `last`: the darts of the turn that is on. */
const misses = (turns: number, last = 3, legs = 1): GameLog => ({
  config: start(2, legs).config,
  turns: Array.from({ length: turns }, (_, i) =>
    Array.from({ length: i < turns - 1 ? 3 : last }, () => ({ segment: "MISS" as const })),
  ),
});

it("says when a leg or a match has no room for another turn", () => {
  expect(now(misses(298))).toBe("throws");
  expect(now(misses(300, 2))).toBe("throws");
  expect(now(misses(300))).toBe("leg-full");
  // In Ann's own turn Next says so.
  expect(now(misses(299))).toBeNull();
  expect(cameraSays("leg-full", 2)).toEqual({
    ...{ status: "Leg too long", line: "It has 300 turns. End the game on a remote." },
  });
  expect(remoteSays("match-full", 2)).toBe("This match has reached 1,500 turns. End the game under Game options.");
});

it("gives a leg of more players more turns, and says how many", () => {
  const four = (turns: number) => {
    const config = { ...start().config, players: ["A", "B", "C", "D"] };
    return now({
      ...misses(turns),
      config: { ...config, computer: { player: (turns - 1) % 4, average: 40 } } as GameLog["config"],
    });
  };
  expect(four(300)).toBe("throws");
  expect(four(599)).toBe("throws");
  expect(four(600)).toBe("leg-full");
  expect(cameraSays("leg-full", 4).line).toBe("It has 600 turns. End the game on a remote.");
  expect(remoteSays("leg-full", 4)).toBe("This leg has reached 600 turns. End the game under Game options.");
});

it("counts the turns of a leg from its own start, and all of them for the match", () => {
  const inLeg = (leg: number, turn: number, more: object = {}) =>
    computersTurn(
      {
        ...gameState(misses(2)),
        ...{ legStartTurn: leg, turnIndex: turn, ...more },
      },
      null,
    );
  expect(inLeg(100, 399)).toBe("leg-full");
  expect(inLeg(100, 398)).toBe("throws");
  expect(inLeg(1400, 1499)).toBe("match-full");
  // Also when it won: there is no next leg.
  expect(inLeg(1400, 1499, { legWinner: 1 })).toBe("match-full");
  expect(inLeg(100, 399, { legWinner: 1 })).toBe("won");
});
