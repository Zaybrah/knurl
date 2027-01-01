import { describe, expect, it } from "vitest";
import {
  checkoutTargets,
  correctDart,
  dartsLostBy,
  doubleAttempts,
  gameState,
  gameTie,
  legWindow,
  newGame,
  playerStats,
  rematchConfig,
  suggestCheckout,
  takeout,
  throwDart,
  undo,
  type CheckoutState,
  type CheckoutsConfig,
  type Game121Config,
  type GameConfig,
  type GameLog,
  type Segment,
} from "./index";

const up = (...players: string[]): Game121Config => ({ kind: "practice", game: "121", players });
const checkouts = (over: Partial<CheckoutsConfig> = {}): CheckoutsConfig => ({
  ...{ kind: "practice", game: "checkouts", players: ["A"], range: "low", turns: 3, rounds: 3, seed: 7 },
  ...over,
});
const st = (log: GameLog) => gameState(log) as CheckoutState;
/** Throws darts (segments) and a takeout ("|"). */
const play = (log: GameLog, script: string) =>
  script
    .split(/\s+/)
    .filter(Boolean)
    .reduce((l, t) => (t === "|" ? takeout(l) : throwDart(l, { segment: t as Segment })), log);
const routeOf = (v: number) => suggestCheckout(v, 3, "double")!.join(" ");
const MISSED = "MISS MISS MISS |";
const game = (config: GameConfig, script = "") => play(newGame(config), script);

describe("121", () => {
  it("has three turns for a number, and goes on with what was left", () => {
    const log = game(up("A"), "T20 S1 MISS | S20");
    expect(st(log)).toMatchObject({ game: "121", finish: [121], turnAt: [2], left: 40, played: [0], total: 10 });
    expect(st(play(log, "D10 |"))).toMatchObject({ left: 20, turnAt: [3] });
  });

  it("goes one up after a finish, in whichever turn, and one down without", () => {
    let log = game(up("A"), `${MISSED} ${routeOf(121)}`);
    // Until the next turn the number that was made stays.
    expect(st(log)).toMatchObject({ finish: [121], turnAt: [2], left: 0, turnClosed: true });
    expect(st(log).rounds).toEqual([[{ finish: 121, madeIn: 2 }]]);
    log = play(log, `| ${MISSED} ${MISSED} ${MISSED}`);
    expect(st(log)).toMatchObject({ finish: [121], turnAt: [1], scores: [121], made: [1], played: [2] });
    expect(st(log).rounds[0]![1]).toEqual({ finish: 122, madeIn: null });
  });

  it("puts back what there was at the start of the turn after a bust, and uses up that turn", () => {
    const log = game(up("A"), "T20 T20 |");
    // 121 - 120 leaves 1: that was the bust.
    expect(gameState(log).turns[0]).toMatchObject({ bust: true, scored: 0 });
    expect(st(log)).toMatchObject({ left: 121, turnAt: [2] });
    expect(st(play(log, "T20 | S20 T20"))).toMatchObject({ left: 61, turnAt: [3] });
  });

  it("gives everybody a number of their own, and skips who had all ten", () => {
    // A makes every number at once. B never does, so A is done after ten turns and B after thirty.
    let log = game(up("A", "B"));
    for (let i = 0; i < 10; i++) log = play(log, `${routeOf(121 + i)} | ${MISSED}`);
    expect(st(log)).toMatchObject({ played: [10, 3], finish: [null, 118], scores: [130, 0], currentPlayer: 1 });
    for (let i = 0; i < 19; i++) {
      expect(gameState(log).currentPlayer).toBe(1);
      log = play(log, MISSED);
    }
    log = play(log, "MISS MISS MISS");
    expect(st(log)).toMatchObject({ finished: true, winner: 0, played: [10, 10] });
    expect(st(log).rounds[1]!.map((r) => r.finish)).toEqual([121, 120, 119, 118, 117, 116, 115, 114, 113, 112]);
    // Undo goes back past the turns that were skipped.
    expect(gameState(undo(undo(undo(undo(log)))))).toMatchObject({ currentPlayer: 1, finished: false });
  });

  it("is a tie on the same highest finish, also when nobody made one", () => {
    let log = game(up("A", "B"));
    for (let i = 0; i < 59; i++) log = play(log, MISSED);
    log = play(log, "MISS MISS MISS");
    expect(gameTie(gameState(log))).toEqual({ players: [0, 1], score: 0 });
  });

  it("counts darts at a finishing double, as in checkout practice", () => {
    const s = gameState(game(up("A"), "T20 S21 MISS".replace("S21", "S1") + " | D20 MISS MISS |"));
    expect(playerStats(s)[0]).toMatchObject({ checkouts: 0, darts: 6 });
    expect(doubleAttempts(gameState(game(up("A"), "T20 S1 S20 | D20")))[0]).toEqual({ D20: { attempts: 1, hits: 1 } });
  });
});

describe("checkout practice with three turns", () => {
  it("everybody gets the same finishes, each at their own pace", () => {
    const config = checkouts({ players: ["A", "B"] });
    const [first, second] = checkoutTargets(config);
    const log = game(config, `${routeOf(first!)} | ${MISSED}`);
    expect(st(log)).toMatchObject({ game: "checkouts", finish: [second, first], turnAt: [1, 1], turnsEach: 3 });
    expect(st(play(log, `${MISSED}`))).toMatchObject({ currentPlayer: 1, finish: [second, first], turnAt: [1, 2] });
  });

  it("deals from 2 to 170 with every finish in reach, and a rematch deals others", () => {
    const config = checkouts({ range: "all", rounds: 30 });
    const targets = Array.from({ length: 40 }, (_, seed) => checkoutTargets({ ...config, seed })).flat();
    expect(Math.min(...targets)).toBeLessThan(10);
    expect(Math.max(...targets)).toBeGreaterThan(160);
    for (const bogey of [159, 162, 163, 165, 166, 168, 169]) expect(targets).not.toContain(bogey);
    expect(rematchConfig(config)).not.toMatchObject({ seed: config.seed });
  });

  it("is the same game as a `checkout` with one turn for each", () => {
    const script = `${MISSED} T20 | S1`;
    const old = st(game({ kind: "checkout", players: ["A"], range: "low", rounds: 3, seed: 7 }, script));
    const { log: _, ...now } = st(game(checkouts({ turns: 1 }), script));
    expect(old).toMatchObject(now);
  });

  it("refuses what isn't a game", () => {
    for (const wrong of [{ turns: 0 }, { turns: 4 }, { turns: 1.5 }, { legs: 2 }, { range: "huge" as "all" }])
      expect(() => newGame(checkouts(wrong))).toThrow();
    expect(() => newGame({ ...up("A"), game: "122" } as unknown as GameConfig)).toThrow("no such practice game");
  });
});

describe("a correction that changes what somebody was at", () => {
  const lost = (log: GameLog, turn: number, index: number, segment: Segment) =>
    dartsLostBy(legWindow(log), turn, index, { segment });

  it("takes away the turns after it, because nobody aimed at that number", () => {
    // 121 in the first turn: the camera saw a miss instead of the double.
    const route = suggestCheckout(121, 3, "double")!;
    const log = game(up("A"), `${route[0]} ${route[1]} MISS | S1 S2 | S1`);
    expect(lost(log, 0, 2, route[2]!)).toEqual({ darts: 3, leg: "goal", winner: null });
    const fixed = correctDart(log, 0, 2, { segment: route[2]! });
    expect(st(fixed)).toMatchObject({ finish: [122], left: 122, turnIndex: 1, turnAt: [1] });
    expect(gameState(fixed).turns[1]!.darts).toEqual([]);
    // No dart of before counts for 122.
    expect(gameState(fixed).turns).toHaveLength(2);
  });

  it("also when it wasn't made after all", () => {
    const route = suggestCheckout(121, 3, "double")!.join(" ");
    const log = game(up("A"), `${MISSED} ${MISSED} ${route} | S20`);
    expect(st(log)).toMatchObject({ finish: [122], left: 102 });
    const fixed = correctDart(log, 2, 2, { segment: "MISS" });
    expect(st(fixed)).toMatchObject({ finish: [120], left: 120, turnIndex: 3 });
  });

  it("takes nothing away while that player hasn't thrown since, whoever is up", () => {
    const route = suggestCheckout(121, 3, "double")!;
    const log = game(up("A", "B"), `${route[0]} ${route[1]} MISS | S20 S20`);
    expect(lost(log, 0, 2, route[2]!).darts).toBe(0);
    const fixed = correctDart(log, 0, 2, { segment: route[2]! });
    expect(st(fixed)).toMatchObject({ currentPlayer: 1, finish: [122, 121], left: 81 });
    // And an empty turn of their own just begins at the other number.
    const alone = game(up("A"), `${route[0]} ${route[1]} MISS |`);
    expect(st(correctDart(alone, 0, 2, { segment: route[2]! }))).toMatchObject({ turnIndex: 1, finish: [122] });
  });

  it("keeps later turns at the same number, and counts them from what is left now", () => {
    const log = game(up("A"), "S20 MISS MISS | S20");
    expect(st(log).left).toBe(81);
    expect(lost(log, 0, 0, "S5").darts).toBe(0);
    expect(st(correctDart(log, 0, 0, { segment: "S5" }))).toMatchObject({ left: 96, turnAt: [2], turnIndex: 1 });
  });

  it("takes away the turns of others after it as well, because all turns are one row", () => {
    const route = suggestCheckout(121, 3, "double")!;
    const log = game(up("A", "B"), `${route[0]} ${route[1]} MISS | ${MISSED} S20 | S5 S5`);
    expect(lost(log, 0, 2, route[2]!)).toMatchObject({ darts: 3, leg: "goal" });
    expect(st(correctDart(log, 0, 2, { segment: route[2]! }))).toMatchObject({ currentPlayer: 0, turnIndex: 2 });
  });

  it("brings somebody back who was done, without touching what the others threw while they were skipped", () => {
    const config = checkouts({ players: ["A", "B"], rounds: 1 });
    const route = suggestCheckout(checkoutTargets(config)[0]!, 3, "double")!;
    const log = game(config, `${route.join(" ")} | ${MISSED} MISS MISS`);
    // A was done, so B had two turns in a row.
    expect(st(log)).toMatchObject({ currentPlayer: 1, turnIndex: 3, turnAt: [1, 2] });
    expect(lost(log, 0, route.length - 1, "MISS").darts).toBe(0);
    const fixed = correctDart(log, 0, route.length - 1, { segment: "MISS" });
    expect(gameState(fixed).turns[3]!.darts).toHaveLength(2);
    // The turn that A was skipped isn't one that A missed.
    expect(st(play(fixed, "MISS |"))).toMatchObject({ currentPlayer: 0, turnAt: [2, 2], played: [0, 0] });
  });

  it("random games: no dart ever counts for a number that its player wasn't at when they threw it", () => {
    let s = 20270101;
    const random = (n: number) => (s = (s * 48271) % 2147483647) % n;
    const darts: Segment[] = ["T20", "S20", "S1", "D20", "D16", "D8", "MISS", "T19", "S7", "DB", "D2", "S5"];
    for (let round = 0; round < 150; round++) {
      const config = random(2) ? up("A", "B", "C") : checkouts({ players: ["A", "B"], rounds: 4, seed: random(1e6) });
      let log = newGame(config);
      /** Per dart that was thrown: what its player was at then. By its place, which makes it another one each time. */
      const thrownAt = new Map<number, number>();
      let nr = 0;
      for (let i = 0; i < 120 && !gameState(log).finished; i++) {
        const now = st(log);
        if (now.turnClosed) log = takeout(log);
        else if (random(12) === 0 && now.turnIndex > 0) {
          const turn = random(now.turnIndex);
          const was = now.turns[turn]!;
          if (was.darts.length === 0) continue;
          const index = random(was.darts.length);
          const old = was.darts[index]!;
          const marker = { segment: darts[random(darts.length)]!, ...(old.x !== undefined && { x: old.x, y: 0 }) };
          log = correctDart(log, turn, index, marker);
        } else {
          thrownAt.set(nr, now.finish[now.currentPlayer]!);
          log = throwDart(log, { segment: darts[random(darts.length)]!, x: nr / 10, y: 0 });
          nr++;
        }
        for (const t of gameState(log).turns)
          for (const d of t.darts)
            if (d.x !== undefined) {
              const number = thrownAt.get(Math.round(d.x * 10));
              expect([round, i, t.goal!.split(" ")[1]]).toEqual([round, i, String(number)]);
            }
      }
    }
  });
});
