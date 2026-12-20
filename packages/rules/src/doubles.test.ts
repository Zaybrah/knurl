import { describe, expect, it } from "vitest";
import { addDoubles, doubleAttempts } from "./doubles";
import { BOBS27_ROUNDS, enterVisit, gameState, newGame, takeout, throwDart, type GameConfig } from "./index";
import { play, x01 } from "./test-helpers";

describe("doubleAttempts", () => {
  it("counts X01 darts thrown on a one-double finish under double out", () => {
    // 101: T20 (41 left, no double finishes it), S1 (40: D20 is the target), then 40 left: D20 missed as S20
    // (20 left: D10), D10 hits and wins.
    const s = gameState(play(x01(["A", "B"], { startScore: 101 }), "T20 S1 S20 | MISS MISS MISS | D10"));
    expect(doubleAttempts(s)[0]).toEqual({ D20: { attempts: 1, hits: 0 }, D10: { attempts: 1, hits: 1 } });
    expect(doubleAttempts(s)[1]).toEqual({});
  });

  it("counts 50 as a bull finish and leaves odd scores and other out rules alone", () => {
    // 110: T20 leaves 50 (the bull), a miss, then the bull.
    const bull = gameState(play(x01(["A"], { startScore: 110 }), "T20 MISS DB"));
    expect(doubleAttempts(bull)[0]).toEqual({ DB: { attempts: 2, hits: 1 } });
    const straight = gameState(play(x01(["A"], { startScore: 101, outMode: "straight" }), "T20 S1 D20"));
    expect(doubleAttempts(straight)[0]).toEqual({});
  });

  it("skips darts filled in by a takeout", () => {
    // 100: T20 leaves 40; the takeout fills in two misses there, which weren't thrown at D20.
    const s = gameState(play(x01(["A", "B"], { startScore: 100 }), "T20 |"));
    expect(doubleAttempts(s)[0]).toEqual({});
    const thrown = gameState(play(x01(["A", "B"], { startScore: 100 }), "T20 MISS"));
    expect(doubleAttempts(thrown)[0]).toEqual({ D20: { attempts: 1, hits: 0 } });
  });

  it("counts every Bob's 27 dart at its round's double, round by round, past turns sat out", () => {
    const bobs: GameConfig = { kind: "bobs27", players: ["A", "B"] };
    // A misses D1..D5 and is out; B hits D1..D5 once each, then throws at D6 and D7 while A sits out.
    let log = newGame(bobs);
    for (let r = 1; r <= 5; r++) {
      log = takeout(throwDart(throwDart(throwDart(log, { segment: "MISS" }), { segment: "S1" }), { segment: "MISS" }));
      log = takeout(throwDart(log, { segment: `D${r}` as "D1" }));
    }
    log = takeout(throwDart(log, { segment: "D6" }));
    log = throwDart(log, { segment: "S7" });
    const [a, b] = doubleAttempts(gameState(log));
    expect(a).toEqual({
      D1: { attempts: 3, hits: 0 },
      D2: { attempts: 3, hits: 0 },
      D3: { attempts: 3, hits: 0 },
      D4: { attempts: 3, hits: 0 },
      D5: { attempts: 3, hits: 0 },
    });
    // B's takeouts filled in two misses each round; only the darts thrown count.
    expect(b!.D1).toEqual({ attempts: 1, hits: 1 });
    expect(b!.D6).toEqual({ attempts: 1, hits: 1 });
    expect(b!.D7).toEqual({ attempts: 1, hits: 0 });
    expect(Object.keys(b!)).toHaveLength(7);
    expect(BOBS27_ROUNDS).toBe(21);
  });

  it("counts Around the Clock darts only in Doubles, at the double of the number being played", () => {
    const doubles = gameState(play({ kind: "clock", players: ["A"], mode: "doubles" }, "S1 D1 D2"));
    expect(doubleAttempts(doubles)[0]).toEqual({ D1: { attempts: 2, hits: 1 }, D2: { attempts: 1, hits: 1 } });
    const any = gameState(play({ kind: "clock", players: ["A"], mode: "any" }, "S1 D2"));
    expect(doubleAttempts(any)[0]).toEqual({});
  });

  it("counts a wrong double and a bust as misses, and a bust takes the visit back", () => {
    // 100: T20 leaves 40 (D20). D10 is a miss at D20 and leaves 20 (D10); D20 then busts (40 > 20): a D10 miss.
    // The bust takes the whole visit back to 100, so A's next visit needs T20 again before D20 checks out.
    const s = gameState(play(x01(["A", "B"], { startScore: 100 }), "T20 D10 D20 | MISS MISS MISS | T20 D20"));
    expect(s.finished).toBe(true);
    expect(doubleAttempts(s)[0]).toEqual({ D20: { attempts: 2, hits: 1 }, D10: { attempts: 1, hits: 0 } });
  });

  it("leaves visits entered as a total out, and keeps the score in step after them", () => {
    // 100: a visit of 60 entered as a total (40 left, no darts known), then B, then A's D20 checks out.
    let log = newGame(x01(["A", "B"], { startScore: 100 }));
    log = takeout(enterVisit(log, { total: 60, darts: 3 }));
    log = takeout(log);
    log = throwDart(log, { segment: "D20" });
    const s = gameState(log);
    expect(s.finished).toBe(true);
    expect(doubleAttempts(s)[0]).toEqual({ D20: { attempts: 1, hits: 1 } });
  });

  it("counts finishes in every leg of a match, and none before a double in opens the score", () => {
    // First to 2 legs from 40: A checks out on D20 in leg 1; in leg 2 B throws first, then A again on D20.
    const match = gameState(play(x01(["A", "B"], { startScore: 40, legs: 2 }), "D20 | MISS MISS MISS | D20"));
    expect(match.finished).toBe(true);
    expect(doubleAttempts(match)[0]).toEqual({ D20: { attempts: 2, hits: 2 } });
    // Double in from 40: the first dart opens the score (D20 checks out at once); S20 before it doesn't open, so
    // it was thrown at 40 left, D20 the target.
    const din = gameState(play(x01(["A"], { startScore: 40, inMode: "double" }), "S20 D20"));
    expect(doubleAttempts(din)[0]).toEqual({ D20: { attempts: 2, hits: 1 } });
  });

  it("puts Bob's 27 round 21 at the double bull", () => {
    let log = newGame({ kind: "bobs27", players: ["A"] });
    for (let r = 0; r < 20; r++) log = takeout(throwDart(log, { segment: `D${r + 1}` as "D1" }));
    log = throwDart(log, { segment: "SB" });
    expect(doubleAttempts(gameState(log))[0]!.DB).toEqual({ attempts: 1, hits: 0 });
  });

  it("starts Around the Clock again at D1 in each leg of a match", () => {
    // First to 2: A goes round on doubles in leg 1 (D1..D20, then DB); leg 2 starts at D1 again.
    const round = [...Array.from({ length: 20 }, (_, i) => `D${i + 1}`), "DB"];
    let log = newGame({ kind: "clock", players: ["A"], mode: "doubles", legs: 2 });
    round.forEach((d, i) => {
      log = throwDart(log, { segment: d as "D1" });
      if (i % 3 === 2 && i < round.length - 1) log = takeout(log);
    });
    log = takeout(log); // the next leg
    log = throwDart(log, { segment: "S1" });
    const [a] = doubleAttempts(gameState(log));
    expect(a!.DB).toEqual({ attempts: 1, hits: 1 });
    expect(a!.D1).toEqual({ attempts: 2, hits: 1 });
  });

  it("adds records", () => {
    expect(
      addDoubles({ D1: { attempts: 2, hits: 1 } }, { D1: { attempts: 1, hits: 1 }, DB: { attempts: 3, hits: 0 } }),
    ).toEqual({
      D1: { attempts: 3, hits: 2 },
      DB: { attempts: 3, hits: 0 },
    });
  });
});
