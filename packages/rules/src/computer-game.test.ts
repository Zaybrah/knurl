import { describe, expect, it } from "vitest";
import {
  GameError,
  computerStep,
  correctDart,
  dartsLostBy,
  enterVisit,
  gameState,
  generatorFor,
  isComputer,
  legWindow,
  newGame,
  removeDart,
  takeout,
  throwDart,
  undo,
  type GameLog,
  type X01Config,
} from "./index";
import { cricket, play, x01 } from "./test-helpers";

/** Ann against the computer, which is the second player. */
const game = (more: Partial<X01Config> = {}) =>
  x01(["Ann", "Computer 40"], { computer: { player: 1, average: 40 }, ...more });
const shown = (log: GameLog) =>
  gameState(log).turns.map((t) => t.darts.map((d) => (d.auto ? "-" : d.segment)).join(" "));
const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof GameError) return `${e.code}: ${e.message}`;
    throw e;
  }
  return "no error";
};

describe("a game with the computer", () => {
  it("knows which player it is, whatever the names are", () => {
    const config = x01(["Computer 40", "Ann"], { computer: { player: 1, average: 40 } });
    expect([0, 1].map((p) => isComputer(config, p))).toEqual([false, true]);
    expect(isComputer(x01(["Computer 40", "Ann"]), 0)).toBe(false);
    expect(isComputer(cricket(), 0)).toBe(false);
  });

  it.each([
    ["alone", { players: ["Computer"], computer: { player: 0, average: 40 } }],
    ["not one of the players", { computer: { player: 2, average: 40 } }],
    ["before the first player", { computer: { player: -1, average: 40 } }],
    ["too low", { computer: { player: 1, average: 19 } }],
    ["too high", { computer: { player: 1, average: 101 } }],
    ["half a point", { computer: { player: 1, average: 40.5 } }],
  ])("refuses a computer that is %s", (_what, more) => {
    expect(refusal(() => newGame(game(more)))).toMatch("invalid-config");
  });

  it("doesn't let anyone change its darts, but does let them change a person's", () => {
    const log = play(game({ startScore: 41, legs: 2 }), "S1 S1 S1 | T5 S3");
    expect(refusal(() => correctDart(log, 1, 0, { segment: "S5" }))).toBe(
      "no-such-dart: The computer's darts can't be changed",
    );
    expect(refusal(() => dartsLostBy(legWindow(log), 1, 0, { segment: "S5" }))).toMatch("no-such-dart");
    // Nor take them out, in its turn and after it.
    for (const at of [log, play(game({ startScore: 41, legs: 2 }), "S1 S1 S1 | T5 S3 | S1")])
      expect(refusal(() => removeDart(at, 1, 0))).toMatch("The computer's darts can't be changed");
    expect(shown(removeDart(log, 0, 1))).toEqual(["S1 MISS S1", "T5 S3"]);
    expect(shown(correctDart(log, 0, 1, { segment: "S5" }))).toEqual(["S1 S5 S1", "T5 S3"]);
    // Ann did win: what the computer threw after it was never thrown.
    expect(dartsLostBy(legWindow(log), 0, 1, { segment: "D20" })).toEqual({ darts: 3, leg: "won", winner: 0 });
    expect(shown(correctDart(log, 0, 1, { segment: "D20" }))).toEqual(["S1 D20"]);
    // Also when it won the last leg.
    const won = play(game({ startScore: 40, legs: 2 }), "S1 S1 S1 | D20 | S1");
    expect(refusal(() => dartsLostBy(legWindow(won), 1, 0, { segment: "S5" }))).toMatch("no-such-dart");
  });
});

describe("what the computer does next", () => {
  const step = (script: string, more: Partial<X01Config> = {}, id = "g_1") =>
    computerStep(gameState(play(game(more), script)), id);

  it("throws, dart by dart, and then ends its turn", () => {
    expect(step("T20 S1 S1 |")).toMatchObject({ segment: expect.any(String) as string });
    expect(step("T20 S1 S1 | S5 S5")).toMatchObject({ segment: expect.any(String) as string });
    expect(step("T20 S1 S1 | S5 S5 S5")).toBe("next");
    expect(step("S1 S1 S1 | T20", { startScore: 40 })).toBe("next");
  });

  it("does nothing when it isn't up, after a leg that it won, and after the game", () => {
    expect(step("")).toBeNull();
    expect(step("T20 S1 S1")).toBeNull();
    expect(step("S1 S1 S1 | D20", { startScore: 40, legs: 2 })).toBeNull();
    expect(step("S1 S1 S1 | D20", { startScore: 40 })).toBeNull();
    expect(computerStep(gameState(play(x01(["Ann", "Computer 40"]), "T20 S1 S1 |")), "g_1")).toBeNull();
    expect(computerStep(gameState(play(cricket(), "T20 S1 S1 |")), "g_1")).toBeNull();
  });

  it("is the same however often it's asked, whatever the person threw, and another one in another game", () => {
    const dart = step("T20 S1 S1 |");
    expect(step("T20 S1 S1 |")).toEqual(dart);
    expect(step("S5 S5 S5 |")).toEqual(dart);
    expect(step("T20 S1 S1 |", {}, "g_2")).not.toEqual(dart);
    expect(step("T20 S1 S1 | S5")).not.toEqual(dart);
    expect(step("T20 S1 S1 | S5 S5 S5 | S1 S1 S1 |")).not.toEqual(dart);
  });

  it("aims at what it has left, with the darts that it has left", () => {
    // Level 100 hits most singles. 57 left with one dart: S17 leaves 40.
    const hits = Array.from({ length: 50 }, (_, i) =>
      step("S1 | S1 S1", { startScore: 59, computer: { player: 1, average: 100 } }, `g_${i}`),
    );
    expect(hits.filter((d) => d !== "next" && d?.segment === "S17").length).toBeGreaterThan(40);
  });
});

describe("undo in a game with the computer", () => {
  it.each([
    ["before its first dart", "T20 S5 S1 |"],
    ["between its darts", "T20 S5 S1 | T20 S1"],
    ["after its last dart", "T20 S5 S1 | T20 S1 S1"],
    ["right after its turn", "T20 S5 S1 | T20 S1 S1 |"],
  ])("goes back to the last dart of a person in one press: %s", (_when, script) => {
    const back = undo(play(game(), script));
    expect(shown(back)).toEqual(["T20 S5 S1"]);
    expect(shown(undo(back))).toEqual(["T20 S5"]);
  });

  it("takes back the misses that Next filled in", () => {
    expect(shown(undo(play(game(), "T20 | T20 S1 S1 |")))).toEqual(["T20"]);
  });

  it("takes back a person's own dart first", () => {
    expect(shown(undo(play(game(), "T20 S5 S1 | T20 S1 S1 | S20 S5")))).toEqual(["T20 S5 S1", "T20 S1 S1", "S20"]);
  });

  it("goes back to a visit that was entered as a total", () => {
    let log = takeout(enterVisit(newGame(game()), { total: 100, darts: 3 }));
    log = undo(play(log, "T20 S1"));
    expect(gameState(log).turns).toHaveLength(1);
    expect(gameState(log).turns[0]!.entered).toMatchObject({ total: 100 });
    expect(gameState(undo(log)).turns[0]!.entered).toBeUndefined();
  });

  it("goes back past a leg that it won, and the turn with which it starts the next one", () => {
    const won = play(game({ startScore: 40, legs: 2 }), "S20 S1 S1 | D20");
    expect(shown(undo(won))).toEqual(["S20 S1 S1"]);
    const next = play(won, "| S1 S1 S1 |");
    expect(gameState(next).turns.map((t) => t.player)).toEqual([0, 1, 1, 0]);
    expect(shown(undo(next))).toEqual(["S20 S1 S1"]);
  });

  it("opens a match again that it won", () => {
    const back = undo(play(game({ startScore: 40 }), "S20 S1 S1 | D20"));
    expect(gameState(back)).toMatchObject({ finished: false, currentPlayer: 0, turnClosed: true });
  });

  it("has nothing to take back when only the computer has thrown", () => {
    const first = game({ computer: { player: 0, average: 40 } });
    for (const script of ["", "T20", "T20 S1 S1", "T20 S1 S1 |"]) {
      expect(refusal(() => undo(play(first, script)))).toBe("nothing-to-undo: Nothing to undo");
    }
  });

  it("goes back to the person before it, with more people", () => {
    const three = x01(["Ann", "Computer 40", "Bob"], { computer: { player: 1, average: 40 } });
    expect(shown(undo(play(three, "T20 S1 S1 | S5 S5 S5 |")))).toEqual(["T20 S1 S1"]);
    expect(shown(undo(play(three, "T20 S1 S1 | S5 S5 S5 | S9 S9 S9 |")))).toEqual([
      "T20 S1 S1",
      "S5 S5 S5",
      "S9 S9 S9",
    ]);
  });

  it("always ends at a person, who lost no more than the last dart", () => {
    let undone = 0;
    for (let n = 0; n < 300; n++) {
      const r = generatorFor(`undo ${n}`);
      const players = ["Ann", "Bob", "Cas"].slice(0, 2 + (n % 2));
      const computer = { player: Math.floor(r() * players.length), average: 40 };
      const config = x01(players, { startScore: 41, legs: 3, outMode: "straight", computer });
      let log = newGame(config);
      const steps = Math.floor(r() * 40);
      for (let i = 0; i < steps && !gameState(log).finished; i++) {
        const next = r() < 0.15 || gameState(log).turnClosed;
        log = next ? takeout(log) : throwDart(log, { segment: r() < 0.3 ? "T7" : "S20" });
      }
      const darts = (of: GameLog) =>
        gameState(of)
          .turns.filter((t) => !isComputer(config, t.player))
          .flatMap((t) => t.darts.filter((d) => !d.auto).map((d) => `${t.turn} ${t.player} ${d.segment}`));
      const before = gameState(log);
      if (refusal(() => undo(log)).startsWith("nothing-to-undo")) {
        expect(before.turns.slice(0, -1).every((t) => isComputer(config, t.player))).toBe(true);
        continue;
      }
      undone++;
      const back = undo(log);
      const now = gameState(back);
      expect(isComputer(config, now.currentPlayer)).toBe(false);
      const ownDart = !isComputer(config, before.currentPlayer) && before.turns.at(-1)!.darts.length > 0;
      expect(darts(back)).toEqual(ownDart ? darts(log).slice(0, -1) : darts(log));
    }
    expect(undone).toBeGreaterThan(200);
  });
});
