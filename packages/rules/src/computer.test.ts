import { describe, expect, it } from "vitest";
import { landing } from "./computer";
import {
  computerDart,
  computerSpread,
  computerTarget,
  gameState,
  generatorFor,
  isValidFinish,
  newGame,
  playerStats,
  segmentValue,
  suggestCheckout,
  takeout,
  throwDart,
  type ComputerSituation,
  type X01Config,
} from "./index";
import { x01Scorer } from "./x01";

const OUT_MODES = ["double", "master", "straight"] as const;
const LEVELS = [20, 30, 40, 50, 60, 70, 80, 90, 100];
const aim = (remaining: number, dartsLeft: number, more: Partial<ComputerSituation> = {}) =>
  computerTarget({ remaining, dartsLeft, opened: true, outMode: "double", ...more });

const TWO: X01Config = {
  ...{ kind: "x01", players: ["Computer", "Ann"], startScore: 501, inMode: "straight", outMode: "double" },
};

/** Plays one leg between two who are just as good, with the game's own scoring. Each dart has its own numbers. */
function playLeg(average: number, leg: number) {
  const { scorer, remaining } = x01Scorer(TWO);
  const spread = computerSpread(average);
  const out = { darts: [0, 0], busts: 0, atDouble: 0 };
  for (let turn = 0; ; turn++) {
    if (turn === 1000) throw new Error(`Leg ${leg} never ends`);
    const p = (leg + turn) % 2;
    scorer.startTurn(p);
    let bust = false;
    for (let i = 0; i < 3 && !bust; i++) {
      const at = { remaining: remaining[p]!, opened: true, dartsLeft: 3 - i, outMode: TWO.outMode };
      if (suggestCheckout(at.remaining, 1)) out.atDouble++;
      const { outcome } = scorer.dart(p, computerDart(at, spread, generatorFor(`leg ${leg} ${turn} ${i}`)));
      out.darts[p]!++;
      if (outcome === "win") return { ...out, points: remaining.map((r) => 501 - r) };
      bust = outcome === "bust";
    }
    if (bust) out.busts++;
    scorer.endTurn(p, bust);
  }
}

function playLegs(average: number, legs: number) {
  const played = Array.from({ length: legs }, (_, i) => playLeg(average, i));
  const sum = (of: (l: (typeof played)[number]) => number) => played.reduce((n, l) => n + of(l), 0);
  return {
    average: (3 * sum((l) => l.points[0]! + l.points[1]!)) / sum((l) => l.darts[0]! + l.darts[1]!),
    checkoutRate: legs / sum((l) => l.atDouble),
    busts: sum((l) => l.busts),
    perLeg: played.map((l) => (3 * l.points[0]!) / l.darts[0]!).sort((a, b) => a - b),
  };
}

describe("what the computer aims at", () => {
  it.each([
    [501, 3, "T20"],
    [180, 3, "T20"],
    [170, 3, "T20"],
    [100, 2, "T20"],
    [40, 1, "D20"],
    [32, 3, "D16"],
    [50, 1, "DB"],
    [50, 2, "S10"],
    [5, 2, "S1"],
  ])("%d with %d darts: %s", (remaining, darts, target) => {
    expect(aim(remaining, darts)).toBe(target);
  });

  it("follows the checkout that the screens show, except that it leaves the bull alone with a dart to spare", () => {
    for (let remaining = 2; remaining <= 170; remaining++) {
      for (const darts of [1, 2, 3]) {
        const route = suggestCheckout(remaining, darts);
        if (route && remaining !== 50) expect(aim(remaining, darts), `${remaining}, ${darts} darts`).toBe(route[0]);
      }
    }
  });

  it("uses its last dart to leave a double", () => {
    expect(aim(57, 1)).toBe("S17");
    expect(aim(45, 1)).toBe("S5");
    expect(aim(39, 1)).toBe("S7");
    expect(aim(3, 1)).toBe("S1");
  });

  it("uses its last dart to leave a finish, also when it lands in the single", () => {
    // T20 leaves 122, but S20 leaves 162. T19 leaves 125 or 163, T18 128 or 164.
    expect(aim(182, 1)).toBe("T18");
    // Not before the last dart: then the next one can put it right.
    expect(aim(182, 2)).toBe("T20");
  });

  it("starts on a double when it has to, also with a score that is lower than two of those", () => {
    expect(aim(501, 3, { opened: false })).toBe("D20");
    expect(aim(42, 3, { opened: false })).toBe("D20");
    expect(aim(41, 3, { opened: false })).toBe("D16");
    expect(aim(41, 3, { opened: false, outMode: "straight" })).toBe("D20");
    expect(aim(30, 3, { opened: false })).toBe("D15");
    expect(aim(7, 3, { opened: false })).toBe("D2");
  });

  it("never aims at something that busts when it hits", () => {
    for (const [outMode, opened] of OUT_MODES.flatMap(
      (o) =>
        [
          [o, true],
          [o, false],
        ] as const,
    )) {
      for (let remaining = outMode === "straight" ? 1 : 2; remaining <= 501; remaining++) {
        for (const dartsLeft of [1, 2, 3]) {
          const target = aim(remaining, dartsLeft, { outMode, opened });
          // From 1 or 3 no double fits: nobody can start there.
          if (!opened && (remaining === 1 || (remaining === 3 && outMode !== "straight"))) continue;
          const left = remaining - segmentValue(target);
          const isFine = left === 0 ? isValidFinish(target, outMode) : left >= (outMode === "straight" ? 1 : 2);
          expect(isFine, `${outMode}: ${target} at ${remaining} with ${dartsLeft}`).toBe(true);
        }
      }
    }
  });
});

describe("where its darts land", () => {
  it("is around the place it aims at, as far to the side as up and down", () => {
    const random = generatorFor("spread");
    const points = Array.from({ length: 20_000 }, () => landing({ x: 30, y: -100 }, 12, random));
    for (const [of, middle] of [
      ["x", 30],
      ["y", -100],
    ] as const) {
      const mean = points.reduce((n, p) => n + p[of], 0) / points.length;
      const spread = Math.sqrt(points.reduce((n, p) => n + (p[of] - mean) ** 2, 0) / points.length);
      expect(Math.abs(mean - middle)).toBeLessThan(0.3);
      expect(Math.abs(spread - 12)).toBeLessThan(0.2);
    }
  });

  it("is always the same for the same dart, and another place for the next one", () => {
    const at: ComputerSituation = { remaining: 501, opened: true, dartsLeft: 3, outMode: "double" };
    const dart = (name: string) => computerDart(at, 20, generatorFor(name));
    expect(dart("g_1 4 0")).toEqual(dart("g_1 4 0"));
    const places = ["g_1 4 0", "g_1 4 1", "g_1 5 0", "g_2 4 0"].map((n) => JSON.stringify(dart(n)));
    expect(new Set(places).size).toBe(4);
  });

  it("is nearer with every higher level", () => {
    for (let average = 20; average < 100; average++) {
      expect(computerSpread(average + 1)).toBeLessThan(computerSpread(average));
    }
    expect(computerSpread(5)).toBe(computerSpread(20));
    expect(computerSpread(140)).toBe(computerSpread(100));
  });
});

describe("the average against somebody who is just as good", () => {
  it.each(LEVELS)("is %d over thousands of legs when that is chosen", (level) => {
    expect(Math.abs(playLegs(level, 4000).average - level)).toBeLessThan(0.5);
  });

  it("is also right between two steps", () => {
    expect(Math.abs(playLegs(47, 4000).average - 47)).toBeLessThan(0.5);
  });

  it("differs from leg to leg", () => {
    const { perLeg } = playLegs(60, 1000);
    expect(perLeg[100]!).toBeLessThan(52);
    expect(perLeg[900]!).toBeGreaterThan(70);
  });

  it("comes with fewer doubles, and now and then a bust, at a low level", () => {
    const [low, high] = [playLegs(30, 1000), playLegs(90, 1000)];
    expect(low.checkoutRate).toBeLessThan(0.12);
    expect(high.checkoutRate).toBeGreaterThan(0.3);
    expect(low.busts).toBeGreaterThan(0);
  });

  it("is what the statistics of a game say", () => {
    let points = 0;
    let darts = 0;
    for (let leg = 0; leg < 300; leg++) {
      let log = newGame(TWO);
      for (let step = 0; step < 1000; step++) {
        const s = gameState(log);
        if (s.kind !== "x01" || s.finished) break;
        const { length } = s.turns.at(-1)!.darts;
        if (s.turnClosed) log = takeout(log);
        else {
          const at = {
            remaining: s.remaining[s.currentPlayer]!,
            opened: true,
            dartsLeft: 3 - length,
            outMode: "double",
          } as const;
          const random = generatorFor(`leg ${leg} ${s.turnIndex} ${length}`);
          log = throwDart(log, computerDart(at, computerSpread(60), random));
        }
      }
      for (const stats of playerStats(gameState(log))) {
        points += stats.points;
        darts += stats.darts;
      }
    }
    expect(Math.abs((3 * points) / darts - 60)).toBeLessThan(2);
  });
});
