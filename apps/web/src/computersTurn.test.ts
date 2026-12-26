import { newGame, gameState, takeout, throwDart, type GameLog } from "@knurl/rules";
import { expect, it } from "vitest";
import { computersTurn, DOUBLE_TAP_MS, doubleTap } from "./computersTurn";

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
