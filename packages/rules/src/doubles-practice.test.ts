import { describe, expect, it } from "vitest";
import {
  DOUBLES,
  dealDoubles,
  doubleAttempts,
  gameState,
  gameTie,
  hasWinner,
  newGame,
  playerStats,
  rematchConfig,
  takeout,
  throwDart,
  undo,
  weakestDoubles,
  type DoubleRecords,
  type DoublesConfig,
  type DoublesState,
  type Segment,
} from "./index";

/** "D16 20 5": twenty darts at D16, of which five hit. */
const records = (...lines: string[]): DoubleRecords =>
  Object.fromEntries(
    lines.map((line) => {
      const [double, attempts, hits] = line.split(" ");
      return [double, { attempts: Number(attempts), hits: Number(hits) }];
    }),
  ) as DoubleRecords;
const USUAL = ["D1 20 6", "D2 20 6", "D3 20 6", "D4 20 1", "D5 20 2", "D6 20 3"];
const config = (...players: string[]): DoublesConfig => ({
  ...{ kind: "practice", game: "doubles", players },
  deals: players.map((_, i) => dealDoubles(records(...USUAL), i)),
});
const st = (log: ReturnType<typeof newGame>) => gameState(log) as DoublesState;

describe("the weakest doubles", () => {
  it("are the three with the lowest share of hits, once six are known", () => {
    expect(weakestDoubles(records(...USUAL))).toEqual(["D4", "D5", "D6"]);
    expect(weakestDoubles(records(...USUAL.slice(1)))).toEqual([]);
    // With nine darts it isn't known, also when none of them hit.
    expect(weakestDoubles(records(...USUAL.slice(1), "D20 9 0"))).toEqual([]);
    expect(weakestDoubles({})).toEqual([]);
  });

  it("one bad evening doesn't make a double the weakest: few darts pull it towards the player's own average", () => {
    // None of 10, against 3 of 60: with ten more darts at the average of 1 in 5 that is 2 of 20 and 5 of 70.
    const some = [...USUAL.slice(0, 3), "D18 40 12", "D19 40 12", "D7 10 0", "D8 60 3"];
    expect(weakestDoubles(records(...some))[0]).toBe("D8");
    expect(weakestDoubles(records(...some))).toContain("D7");
  });

  it("with the same share the one with more darts goes first, and then the lowest number", () => {
    const same = ["DB 20 2", "D9 20 2", "D3 20 2", "D1 30 9", "D2 30 9", "D5 30 9"];
    expect(weakestDoubles(records(...same))).toEqual(["D3", "D9", "DB"]);
    // An average of 1 in 5: 2 of 30 and 0 of 10 are as weak then, 4 of 40 and 2 of 20.
    const even = ["D1 20 5", "D2 20 5", "D3 10 0", "D5 20 6", "D6 20 6", "D9 30 2"];
    expect(weakestDoubles(records(...even))).toEqual(["D9", "D3", "D1"]);
  });
});

describe("dealing", () => {
  it("gives the three weakest twice and four others once, never the same twice in a row", () => {
    const orders = new Set<string>();
    for (let seed = 0; seed < 300; seed++) {
      const { doubles, weakest } = dealDoubles(records(...USUAL), seed);
      expect(doubles).toHaveLength(10);
      const times = (d: Segment) => doubles.filter((x) => x === d).length;
      for (const d of ["D4", "D5", "D6"] as const) expect(times(d)).toBe(2);
      expect(new Set(doubles).size).toBe(7);
      expect(doubles.some((d, i) => d === doubles[i - 1])).toBe(false);
      expect(weakest[0]).toEqual({ double: "D4", darts: 20, hits: 1 });
      orders.add(doubles.join());
    }
    expect(orders.size).toBeGreaterThan(290);
    expect(dealDoubles(records(...USUAL), 5)).toEqual(dealDoubles(records(...USUAL), 5));
  });

  it("gives ten different ones at random when too little is known, each as likely", () => {
    const times = new Map<Segment, number>();
    for (let seed = 0; seed < 2100; seed++) {
      const { doubles, weakest } = dealDoubles({}, seed);
      expect(weakest).toEqual([]);
      expect(new Set(doubles).size).toBe(10);
      for (const d of doubles) times.set(d, (times.get(d) ?? 0) + 1);
    }
    // A thousand each on average.
    for (const d of DOUBLES) expect(Math.abs(times.get(d)! - 1000)).toBeLessThan(150);
  });
});

describe("the game", () => {
  it("counts every dart in the double of the round, and ends after ten rounds each", () => {
    const c = config("A", "B");
    let log = newGame(c);
    for (let round = 0; round < 10; round++)
      for (const player of [0, 1]) {
        const double = c.deals![player]!.doubles[round]!;
        expect(st(log).rounds[player]!.at(-1)).toEqual({ double, darts: 0, hits: 0 });
        // Somebody else's double, or the single of it, is a miss.
        for (const segment of player === 0 ? [double, "MISS", double] : (["MISS", "S1", double] as const))
          log = throwDart(log, { segment: segment as Segment });
        if (!gameState(log).finished) log = takeout(log);
      }
    const s = st(log);
    expect(s).toMatchObject({ finished: true, scores: [20, 10] });
    expect(playerStats(s).map((p) => [p.marks, p.darts])).toEqual([
      [20, 30],
      [10, 30],
    ]);
    // Everybody had their own doubles, so nobody won.
    expect(hasWinner(c)).toBe(false);
    expect(gameTie(s)).toBeNull();
    expect(hasWinner(config("A"))).toBe(true);
    const first = c.deals![0]!.doubles[0]!;
    const at = c.deals![0]!.doubles.filter((d) => d === first).length * 3;
    expect(doubleAttempts(s)[0]![first]).toMatchObject({ attempts: at });
    expect(st(undo(log))).toMatchObject({ finished: false, scores: [20, 9], deals: c.deals });
  });

  it("needs a deal for everybody, and a rematch is dealt again", () => {
    const { deals, ...without } = config("A", "B");
    expect(() => newGame(without)).toThrow("ten doubles");
    expect(() => newGame({ ...without, deals: deals!.slice(1) })).toThrow("ten doubles");
    expect(() => newGame({ ...without, deals: [{ doubles: ["D1"], weakest: [] }, deals![1]!] })).toThrow("ten doubles");
    expect(rematchConfig(config("A", "B"))).toMatchObject({ players: ["B", "A"], deals: undefined });
  });
});
