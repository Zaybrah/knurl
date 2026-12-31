import { describe, expect, it } from "vitest";
import {
  BULL_APART_MM,
  bullAgain,
  bullByHand,
  bullDistances,
  bullStarts,
  canMeasure,
  decideBull,
  gameAfterBull,
  newBull,
  newGame,
  startingWith,
  type BullDart,
  type BullLog,
  type GameConfig,
} from "./index";

const match = (players: string[]): GameConfig => ({
  ...{ kind: "x01", players, startScore: 501, inMode: "straight", outMode: "double", bull: true },
});
const NAMES = ["Ann", "Bob", "Cas", "Dee", "Eve", "Fay"];
const thrown = (...darts: (number | BullDart)[]): BullLog => ({
  ...newBull(match(NAMES.slice(0, darts.length))),
  darts: darts.map((d) => (typeof d === "number" ? { mm: d } : d)),
});

describe("who starts", () => {
  it("nobody, until everybody has thrown", () => {
    const log = { ...newBull(match(["Ann", "Bob"])), darts: [{ mm: 2 }] };
    expect(decideBull(log)).toBe(log);
  });

  it("whoever is clearly closest", () => {
    expect(decideBull(thrown(31, 12))).toMatchObject({ starts: 1, measured: true });
    expect(decideBull(thrown(20, 90, 60))).toMatchObject({ starts: 0 });
    // One beside the board doesn't matter as long as somebody hit it.
    expect(decideBull(thrown(200, 100))).toMatchObject({ starts: 1 });
  });

  it("people say it when the closest ones are less than 8 mm apart", () => {
    expect(BULL_APART_MM).toBe(8);
    expect(decideBull(thrown(20, 27.9)).asks).toEqual([0, 1]);
    expect(decideBull(thrown(20, 28)).starts).toBe(0);
    expect(decideBull(thrown(60, 24, 20)).asks).toEqual([1, 2]);
    expect(decideBull(thrown(25, 24, 20)).asks).toEqual([0, 1, 2]);
    // One of them just in the bull and the other one just beside it.
    expect(decideBull(thrown(6, 7)).asks).toEqual([0, 1]);
  });

  it("nor is it clear when the cameras don't agree where a dart is that matters", () => {
    const unsure = { mm: 40, least: 15, most: 40 };
    expect(decideBull(thrown(20, unsure)).asks).toEqual([0, 1]);
    expect(decideBull(thrown(20, { ...unsure, least: 30 })).starts).toBe(0);
    expect(decideBull(thrown({ mm: 10, least: 10, most: 30 }, 35)).asks).toEqual([0, 1]);
  });

  it("nor when they saw more darts than there are people", () => {
    expect(decideBull(thrown(20, 90), true).asks).toEqual([0, 1]);
  });

  it("two in the inner bull throw again, and only those", () => {
    const again = decideBull(thrown(2, 60, 6));
    expect(again).toMatchObject({ round: 1, throwers: [0, 2], darts: [], clears: "bull", before: [2, 60, 6] });
    expect(bullDistances(again)).toEqual([null, 60, null]);
    expect(bullDistances({ ...again, darts: [{ mm: 9 }] })).toEqual([9, 60, null]);
    // The first dart of that round is of the first one who throws in it.
    expect(decideBull({ ...again, darts: [{ mm: 90 }, { mm: 20 }] }).starts).toBe(2);
  });

  it("not without the one beside the bull who may be just as close", () => {
    expect(decideBull(thrown(2, 7, 3)).asks).toEqual([0, 1, 2]);
  });

  it("everybody throws again when nobody hit the board", () => {
    expect(decideBull(thrown(171, 180))).toMatchObject({ round: 1, throwers: [0, 1], clears: "missed" });
    expect(decideBull(thrown(170, 180)).starts).toBe(0);
  });
});

describe("the distances", () => {
  it("go when a person said who starts, or when nobody knows whose they are", () => {
    const log = thrown(31, 12);
    expect(bullDistances(log)).toEqual([31, 12]);
    expect(bullDistances(decideBull(log))).toEqual([31, 12]);
    expect(bullDistances(bullStarts(log, 0))).toEqual([null, null]);
    expect(bullDistances(bullByHand(log))).toEqual([null, null]);
  });

  it("a round that people decide leaves the next one to the cameras", () => {
    expect(canMeasure(thrown(1, 2, 3))).toBe(true);
    expect(canMeasure(bullByHand(thrown(1, 2)))).toBe(false);
    expect(canMeasure(bullAgain(bullByHand(thrown(1, 2)), [0, 1], "close"))).toBe(true);
    // A camera counts three darts in one visit.
    expect(canMeasure(thrown(1, 2, 3, 4))).toBe(false);
  });
});

describe("the game that follows", () => {
  it("begins with the closest one, and the others keep their order", () => {
    const log = newBull(match(["Ann", "Bob", "Cas"]));
    expect(gameAfterBull(log, 1)).toEqual({ ...log.config, players: ["Bob", "Cas", "Ann"] });
    expect(gameAfterBull(log, 0).players).toEqual(["Ann", "Bob", "Cas"]);
    expect(() => newGame(gameAfterBull(log, 2))).not.toThrow();
  });

  it("takes the computer and the boards along", () => {
    const config: GameConfig = { kind: "cricket", players: ["Ann", "Bob", "Cas"], mode: "standard" };
    const computer = { player: 0, average: 40 };
    expect(startingWith({ ...config, computer }, 2)).toMatchObject({
      players: ["Cas", "Ann", "Bob"],
      computer: { player: 1, average: 40 },
    });
    expect(startingWith({ ...config, boards: [1, 2, 2] }, 1).boards).toEqual([2, 2, 1]);
  });

  it("is a match between people at one board", () => {
    const x01 = match(["Ann", "Bob"]);
    expect(() => newBull({ ...x01, bull: undefined } as GameConfig)).toThrow("Nobody throws");
    expect(() => newBull(match(["Ann"]))).toThrow("two players");
    expect(() => newBull({ ...x01, computer: { player: 1, average: 40 } } as GameConfig)).toThrow("computer");
    expect(() => newBull({ ...x01, boards: [1, 1] })).toThrow("Two homes");
    const clock = { kind: "clock", players: ["Ann", "Bob"], mode: "any", bull: true } as GameConfig;
    expect(() => newBull(clock)).toThrow("Only a match");
  });

  it("nobody starts who isn't there", () => {
    expect(() => bullStarts(thrown(1, 2), 2)).toThrow("no such player");
    expect(() => bullStarts(thrown(1, 2), -1)).toThrow("no such player");
  });
});
