import { describe, expect, it } from "vitest";
import { dartAt } from "./computer";
import { cricketScorer } from "./cricket";
import {
  computerStep,
  correctDart,
  CRICKET_TARGETS,
  cricketSpread,
  cricketTarget,
  gameState,
  generatorFor,
  isComputer,
  maxTurnsPerLeg,
  newGame,
  playerStats,
  rematchConfig,
  takeout,
  throwDart,
  undo,
  type CricketConfig,
  type GameConfig,
} from "./index";
import { play } from "./test-helpers";

type Mode = CricketConfig["mode"];
const MODES: readonly Mode[] = ["standard", "cutthroat"];

/** Marks as "20:3 19:1", for each player. The rest is 0. */
const marksOf = (text: string) => {
  const hits = new Map(text.split(" ").map((m) => m.split(":").map(Number) as [number, number]));
  return CRICKET_TARGETS.map((t) => hits.get(t) ?? 0);
};
/** What the first player aims at. */
const aim = (mode: Mode, points: number[], ...marks: string[]) =>
  cricketTarget({ marks: marks.map(marksOf), points }, 0, mode);

const ALL = "20:3 19:3 18:3 17:3 16:3 15:3 25:3";

describe("what the computer aims at in Cricket", () => {
  it("closes its numbers from 20 down to 15, and then the bull", () => {
    expect(aim("standard", [0, 0], "", "")).toBe("T20");
    expect(aim("standard", [0, 0], "20:2", "")).toBe("T20");
    expect(aim("standard", [0, 0], "20:3", "20:3 19:3")).toBe("T19");
    // One that it hit by accident is skipped.
    expect(aim("standard", [0, 0], "20:3 19:3 18:3 17:1", "")).toBe("T17");
    expect(aim("standard", [0, 0], "20:3 19:3 18:3 17:3 16:3 15:3 25:1", "")).toBe("DB");
  });

  it("scores when it is behind, on the highest number that an opponent still has open", () => {
    expect(aim("standard", [0, 20], "20:3 19:3", "")).toBe("T20");
    expect(aim("standard", [0, 20], "20:3 19:3", "20:3")).toBe("T19");
    // Not when it is level or ahead.
    expect(aim("standard", [20, 20], "20:3 19:3", "")).toBe("T18");
    expect(aim("standard", [40, 20], "20:3 19:3", "")).toBe("T18");
    // It has nothing to score on yet.
    expect(aim("standard", [0, 20], "20:2", "20:3")).toBe("T20");
    expect(aim("standard", [0, 20], "20:3", "20:3 19:3")).toBe("T19");
  });

  it("looks at the best of more opponents, and scores on a number that any of them has open", () => {
    expect(aim("standard", [30, 0, 40], "20:3 19:3", "20:3", "20:3 19:3")).toBe("T19");
    expect(aim("standard", [40, 0, 30], "20:3 19:3", "20:3", "20:3 19:3")).toBe("T18");
  });

  it("gives points in cut-throat, to the opponent with the fewest", () => {
    expect(aim("cutthroat", [20, 0], "20:3 19:3", "20:3")).toBe("T19");
    expect(aim("cutthroat", [0, 20], "20:3 19:3", "20:3")).toBe("T18");
    // The third player has 20 open, but has more points already: that doesn't help.
    expect(aim("cutthroat", [30, 0, 60], "20:3 19:3", "20:3", "")).toBe("T19");
  });

  it("goes on scoring when everything is closed and it is still behind", () => {
    expect(aim("standard", [0, 25], ALL, "20:3 25:3")).toBe("T19");
    expect(aim("standard", [0, 25], ALL, "20:3 19:3 18:3 17:3 16:3 15:3")).toBe("DB");
    expect(aim("cutthroat", [25, 0], ALL, "20:3 25:3")).toBe("T19");
  });
});

/** One leg with the game's own scoring, between players of these levels. */
function playLeg(mode: Mode, levels: readonly number[], name: string, first = 0) {
  const { scorer, marks, points } = cricketScorer({ kind: "cricket", players: levels.map(String), mode });
  const spreads = levels.map(cricketSpread);
  for (let turn = 0; turn < 5000; turn++) {
    const p = (first + turn) % levels.length;
    scorer.startTurn(p);
    for (let i = 0; i < 3; i++) {
      const target = cricketTarget({ marks, points }, p, mode);
      const isDone = marks[p]!.every((m) => m >= 3);
      if (isDone) {
        // Otherwise it would throw for nothing, for ever.
        const at = CRICKET_TARGETS.findIndex((t) => target === (t === 25 ? "DB" : `T${t}`));
        const isOpen = marks.some((m, o) => o !== p && m[at]! < 3);
        expect(isOpen, `${name}: ${target} in turn ${turn}`).toBe(true);
      }
      const dart = dartAt(target, spreads[p]!, generatorFor(`${name} ${turn} ${i}`));
      const { outcome, winner } = scorer.dart(p, dart);
      if (outcome === "win") return { winner: winner!, turns: turn + 1 };
    }
    scorer.endTurn(p, false);
  }
  throw new Error(`${name} never ends`);
}
/** The first level's share of the wins. Both throw first as often. */
const winsOf = (mode: Mode, a: number, b: number, legs = 2000) =>
  Array.from({ length: legs }, (_, i) => playLeg(mode, [a, b], `${mode} ${a} ${b} ${i}`, i % 2)).filter(
    ({ winner }) => winner === 0,
  ).length / legs;

describe.each(MODES)("the level in Cricket, %s", (mode) => {
  it("is fair: just as good means that each wins half", { timeout: 20_000 }, () => {
    for (const level of [20, 40, 60, 100]) {
      const share = winsOf(mode, level, level);
      expect(share, `${level}`).toBeGreaterThan(0.46);
      expect(share, `${level}`).toBeLessThan(0.54);
    }
  });

  it("makes ten more win at least three of five, and twenty more three of four", { timeout: 20_000 }, () => {
    for (const level of [20, 40, 60, 90]) expect(winsOf(mode, level + 10, level), `${level}`).toBeGreaterThan(0.6);
    for (const level of [20, 50, 80]) expect(winsOf(mode, level + 20, level), `${level}`).toBeGreaterThan(0.76);
  });

  it("ends every leg of two before the server stops it, also at the lowest level", { timeout: 20_000 }, () => {
    for (let i = 0; i < 1500; i++) {
      expect(playLeg(mode, [20, 20], `low ${i}`, i % 2).turns).toBeLessThan(maxTurnsPerLeg(2));
    }
  });

  it.each([3, 4, 5, 6])("and those of %d", { timeout: 20_000 }, (players) => {
    const levels = Array.from({ length: players }, () => 20);
    for (let i = 0; i < 200; i++)
      expect(playLeg(mode, levels, `${players} low ${i}`, i % players).turns).toBeLessThan(maxTurnsPerLeg(players));
  });
});

it("gives a leg of one or two players 300 turns, and 150 more for each further one", () => {
  expect([1, 2, 3, 4, 5, 6].map(maxTurnsPerLeg)).toEqual([300, 300, 450, 600, 750, 900]);
});

describe("a game of Cricket with the computer", () => {
  const game = (more: Partial<CricketConfig> = {}): GameConfig => ({
    ...{ kind: "cricket", players: ["Ann", "Computer 40"], mode: "standard" },
    ...{ computer: { player: 1, average: 40 }, ...more },
  });

  it("knows who it is, keeps it in a rematch, and refuses the same settings as in X01", () => {
    expect([0, 1].map((p) => isComputer(game(), p))).toEqual([false, true]);
    expect(rematchConfig(game())).toMatchObject({
      ...{ players: ["Computer 40", "Ann"], computer: { player: 0, average: 40 } },
    });
    for (const computer of [
      { player: 2, average: 40 },
      { player: 1, average: 101 },
    ])
      expect(() => newGame(game({ computer }))).toThrow("computer");
    expect(() => newGame(game({ players: ["Computer"], computer: { player: 0, average: 40 } }))).toThrow("somebody");
  });

  it("throws in its own turn, at what the rule says, and the same dart when it is asked again", () => {
    const step = (script: string, id = "g_1", average = 40) =>
      computerStep(gameState(play(game({ computer: { player: 1, average } }), script)), id);
    expect(step("T20 S1 S1")).toBeNull();
    const dart = step("T20 S1 S1 |");
    expect(dart).toMatchObject({ segment: expect.any(String) as string });
    expect(step("T20 S1 S1 |")).toEqual(dart);
    expect(step("T20 S1 S1 |", "g_2")).not.toEqual(dart);
    expect(step("T20 S1 S1 | S5 S5 S5")).toBe("next");
    // It has closed 20 and 19, and 20 is still open for Ann. Level: it closes 18. Behind: it scores on 20.
    const often = (script: string, number: string) =>
      Array.from({ length: 60 }, (_, i) => step(script, `g_${i}`, 100)).filter(
        (d) => d !== "next" && d?.segment.slice(1) === number,
      ).length;
    expect(often("S1 S1 S1 | T20 T19", "18")).toBeGreaterThan(40);
    expect(often("T18 T18 S1 | T20 T19", "20")).toBeGreaterThan(40);
  });

  it(
    "plays a whole match with one that throws for a person, and the statistics call it 1.4 marks per round",
    { timeout: 20_000 },
    () => {
      let [marks, darts] = [0, 0];
      for (let n = 0; n < 60; n++) {
        const computer = { player: n % 2, average: 40 };
        const config = game({ legs: 2, computer });
        let log = newGame(config);
        for (let i = 0; i < 5000 && !gameState(log).finished; i++) {
          const s = gameState(log);
          if (s.kind !== "cricket") throw new Error("kind");
          const its = computerStep(s, `match ${n}`);
          if (its !== null) log = its === "next" ? takeout(log) : throwDart(log, its);
          else if (s.turnClosed) log = takeout(log);
          else {
            const target = cricketTarget(s, s.currentPlayer, "standard");
            log = throwDart(log, dartAt(target, cricketSpread(40), generatorFor(`ann ${n} ${i}`)));
          }
        }
        expect(gameState(log).finished).toBe(true);
        const stats = playerStats(gameState(log))[computer.player]!;
        marks += stats.marks;
        darts += stats.darts;
      }
      expect((3 * marks) / darts).toBeGreaterThan(1.3);
      expect((3 * marks) / darts).toBeLessThan(1.5);
    },
  );

  it("goes back past its turn with Undo, and nobody can change its darts", () => {
    const log = play(game(), "T20 S5 S1 | T20 S19");
    const darts = (l: typeof log) => gameState(l).turns.map((t) => t.darts.map((d) => d.segment).join(" "));
    expect(darts(undo(log))).toEqual(["T20 S5 S1"]);
    expect(() => correctDart(log, 1, 0, { segment: "S5" })).toThrow("The computer's darts can't be changed");
    expect(darts(correctDart(log, 0, 1, { segment: "S20" }))).toEqual(["T20 S20 S1", "T20 S19"]);
  });
});
