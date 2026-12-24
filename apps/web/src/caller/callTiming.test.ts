import { correctDart, gameState, newGame, takeout, throwDart, type GameLog, type Segment } from "@knurl/rules";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { callsFor } from "./calls";
import { CallTiming, SETTLE_MS } from "./callTiming";
import { english } from "./phrasebook";

let log: GameLog;
let said: string[];
let timing: CallTiming;
beforeEach(() => {
  vi.useFakeTimers();
  log = newGame({ kind: "x01", players: ["Ann", "Bob"], startScore: 101, inMode: "straight", outMode: "double" });
  said = [];
  timing = new CallTiming();
});
afterEach(() => void vi.useRealTimers());

const caller = {
  calls: (before: ReturnType<typeof gameState>, now: ReturnType<typeof gameState>) =>
    callsFor(before, now, true, english),
  speak: (phrases: string[]) => void said.push(...phrases),
};
const see = (settle: boolean, id = "g1") => timing.see(id, gameState(log), settle, caller);
const dart = (segment: Segment, settle: boolean) => {
  log = throwDart(log, { segment });
  see(settle);
};
const shot = english.gameShot();

it("speaks at once with one camera", () => {
  see(false);
  for (const s of ["S20", "S20", "S20"] as const) dart(s, false);
  expect(said).toEqual([english.visit(60)]);
});

it("reads the settled score with several, once, however often it changed meanwhile", () => {
  see(true);
  for (const s of ["S20", "S20", "S5"] as const) dart(s, true);
  vi.advanceTimersByTime(SETTLE_MS - 1);
  log = correctDart(log, 0, 2, { segment: "S20" });
  see(true);
  expect(said).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(said).toEqual([english.visit(60)]);
  // A later change is called again, as after a person's correction.
  log = correctDart(log, 0, 0, { segment: "D20" });
  see(true);
  vi.advanceTimersByTime(SETTLE_MS);
  expect(said).toEqual([english.visit(60), english.visit(80)]);
});

it("doesn't wait for the third dart from the first one on", () => {
  see(true);
  dart("S20", true);
  dart("S20", true);
  vi.advanceTimersByTime(SETTLE_MS - 1);
  dart("S20", true);
  vi.advanceTimersByTime(SETTLE_MS - 1);
  expect(said).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(said).toEqual([english.visit(60)]);
});

it("doesn't call a finish that wasn't one", () => {
  see(true);
  for (const s of ["T20", "S1", "D20"] as const) dart(s, true);
  log = correctDart(log, 0, 2, { segment: "S20" });
  see(true);
  vi.advanceTimersByTime(SETTLE_MS);
  expect(said).not.toContain(shot);
  expect(said).toEqual([english.visit(81)]);
});

it("also says what the next player requires, when they are up by then", () => {
  see(true);
  for (const s of ["S20", "S20", "S20"] as const) dart(s, true);
  log = takeout(log);
  see(true);
  vi.advanceTimersByTime(SETTLE_MS);
  expect(said).toEqual([english.visit(60), english.require("Bob", 101)]);
});

it("says nothing about another game, or after it was told to forget", () => {
  see(true);
  for (const s of ["S20", "S20", "S20"] as const) dart(s, true);
  see(true, "g2");
  vi.advanceTimersByTime(SETTLE_MS);
  log = takeout(log);
  see(true, "g2");
  timing.forget();
  vi.advanceTimersByTime(SETTLE_MS);
  see(true, "g2");
  expect(said).toEqual([]);
});
