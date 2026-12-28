/** What the screens of a home ask about its own last turn while the other home is up. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { twoHomes, x01 } from "./cameras/two-homes-setup";
import { FULL_TURN_MS } from "./hub";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const DARTS: [number, number][] = [
  [0, -100],
  [0, 100],
  [90, 0],
];
/** Ann's camera counted three darts, and Bob is up. */
const over = (boards = [1, 2]) => {
  const g = twoHomes(x01(boards));
  const a = g.camera(1, "a");
  for (const at of DARTS) {
    a.sees(...at);
    a.watches();
    g.clock.now += 500;
  }
  g.clock.now += FULL_TURN_MS;
  a.watches();
  expect(g.up()).toBe("Bob");
  return { ...g, a };
};
const FOURTH = [{ turn: 0, dart: { segment: "T19", x: -30, y: 95 } }];

describe("one dart too many", () => {
  it.each([false, true])("is asked at once, also when the page began a new visit: %s", (isNewVisit) => {
    const g = over();
    if (isNewVisit) g.a.newVisit();
    expect(g.a.sees(-30, 95)).toBe("late");
    expect(g.ann.state().fourthDarts).toEqual(FOURTH);
    // Somebody who opens the page now sees it too.
    expect(g.join("remote", 1).state().fourthDarts).toEqual(FOURTH);
  });

  it("also when it was on its way as the turn went over", () => {
    const g = twoHomes(x01([1, 2]));
    const a = g.camera(1, "a");
    for (const at of DARTS) {
      a.sees(...at);
      g.clock.now += 600;
    }
    const then = a.expected();
    g.clock.now += FULL_TURN_MS;
    expect([g.up(), a.sees(-30, 95, then)]).toEqual(["Bob", "late"]);
    expect(g.ann.state().fourthDarts).toEqual(FOURTH);
  });

  it("also in the 2 seconds before the turn goes over", () => {
    const g = twoHomes(x01([1, 2]));
    const a = g.camera(1, "a");
    for (const at of DARTS) {
      a.sees(...at);
      g.clock.now += 500;
    }
    expect(g.up()).toBe("Ann");
    a.sees(-30, 95);
    expect(g.ann.state().fourthDarts).toEqual(FOURTH);
  });

  it("goes when somebody fixes a dart, and that gives the turn back", () => {
    const g = over();
    g.a.sees(-30, 95);
    g.ann.send({ type: "remove", turn: 0, index: 2 });
    expect([g.up(), g.ann.state().fourthDarts]).toEqual(["Ann", undefined]);
  });

  it("goes when somebody gives the wrong one its score, also after Bob has thrown", () => {
    const g = over();
    g.a.sees(-30, 95);
    g.bob.queue({ type: "throw", dart: { segment: "S1" } });
    expect(g.ann.state().fourthDarts).toEqual(FOURTH);
    g.ann.send({ type: "correct", turn: 0, index: 2, dart: { segment: "T19", x: -30, y: 95 } });
    expect([g.up(), g.ann.state().fourthDarts]).toEqual(["Bob", undefined]);
  });

  /** Three more in her turn, each in a place of its own. */
  const three = (g: ReturnType<typeof over>, y: number) => {
    g.a.newVisit();
    for (const x of [-60, 0, 60]) {
      expect(g.a.sees(x, y)).toBe("changed");
      g.clock.now += 1500;
    }
  };

  it("goes when her next turn begins, and in a new game", () => {
    const g = over();
    g.a.sees(-30, 95);
    g.bob.next();
    expect([g.up(), g.ann.state().fourthDarts]).toEqual(["Ann", undefined]);
    three(g, 30);
    expect(g.ann.state().fourthDarts).toBeUndefined();
    const other = over();
    other.a.sees(-30, 95);
    other.ann.send({ type: "game.start", config: x01([1, 2]), follows: other.ann.state().game!.id });
    expect(other.ann.state().fourthDarts).toBeUndefined();
    other.clock.now += 10_000;
    three(other, 30);
    expect([other.turns()[0]!.split(" ").length, other.ann.state().fourthDarts]).toEqual([3, undefined]);
  });

  it("goes when Bob wins the match", () => {
    const g = twoHomes(x01([1, 2], 170));
    const a = g.camera(1, "a");
    for (const at of DARTS) a.sees(...at);
    g.clock.now += FULL_TURN_MS;
    a.sees(-30, 95);
    expect(g.ann.state().fourthDarts).toEqual(FOURTH);
    g.bob.queue({ type: "visit", visit: { total: 170, darts: 3 } });
    expect(g.ann.state().game!.summary.finished).toBe(true);
    expect(g.ann.state().fourthDarts).toBeUndefined();
  });

  it("is about the first one that it saw after that turn", () => {
    const g = over();
    g.a.sees(-30, 95);
    g.a.sees(-60, 20);
    expect(g.ann.state().fourthDarts).toEqual(FOURTH);
  });

  it("isn't asked about a dart from when the turn still had room", () => {
    const g = twoHomes(x01([1, 2]));
    const a = g.camera(1, "a");
    a.sees(0, -100);
    g.ann.next();
    // Next was a mistake. She throws on, and takes it back a moment later.
    expect(a.sees(-30, 95)).toBe("late");
    g.ann.send({ type: "undo" });
    g.clock.now += 3000;
    a.sees(0, 100);
    g.clock.now += 1500;
    a.sees(90, 0);
    expect([g.turns(), g.ann.state().fourthDarts]).toEqual([["T20 T3 S6"], undefined]);
  });

  it("isn't asked when the darts came out first, when she tapped one of them, or for a dart it knows", () => {
    const out = over();
    out.a.seesOut();
    out.a.sees(-30, 95);
    expect(out.ann.state().fourthDarts).toBeUndefined();

    const tapped = twoHomes(x01([1, 2]));
    const a = tapped.camera(1, "a");
    for (const at of DARTS.slice(0, 2)) a.sees(...at);
    tapped.ann.queue({ type: "throw", dart: { segment: "S5" } });
    tapped.clock.now += FULL_TURN_MS;
    a.sees(-30, 95);
    expect(tapped.ann.state().fourthDarts).toBeUndefined();

    const known = over();
    known.a.newVisit();
    known.a.sees(1, -100);
    expect(known.ann.state().fourthDarts).toBeUndefined();
  });

  it("isn't asked after a turn with fewer than three", () => {
    const g = twoHomes(x01([1, 2]));
    const a = g.camera(1, "a");
    a.sees(0, -100);
    g.ann.next();
    a.sees(-30, 95);
    expect(g.ann.state().fourthDarts).toBeUndefined();
  });

  it("both homes can have one at the same time", () => {
    const g = over();
    g.a.sees(-30, 95);
    const b = g.camera(2, "b");
    for (const at of DARTS) b.sees(...at);
    b.sees(-30, 95);
    expect(g.ann.state().fourthDarts).toEqual([...FOURTH, { ...FOURTH[0], turn: 1 }]);
  });
});

describe("darts that are still in the board", () => {
  it("are told for the board where a camera still sees them", () => {
    const g = over();
    expect(g.ann.state().dartsLeft).toEqual([1]);
    g.a.seesOut();
    expect(g.ann.state().dartsLeft).toBeUndefined();
  });

  it("without a word from the game: when the camera begins to doubt it, or is gone", () => {
    const g = over();
    g.a.watches({ doubtsDartsOut: true });
    expect(g.ann.state().dartsLeft).toBeUndefined();
    g.a.watches();
    expect(g.ann.state().dartsLeft).toEqual([1]);
    g.a.leave();
    expect(g.ann.state().dartsLeft).toBeUndefined();
  });

  it("not while a dart waits there for its turn: that one stays in the board", () => {
    const g = over();
    g.bob.queue({ type: "visit", visit: { total: 60, darts: 3 } });
    g.a.newVisit();
    expect(g.a.sees(-30, 20)).toBe("waits for its turn");
    expect(g.ann.state().dartsLeft).toBeUndefined();
  });

  it("not for a room with one board", () => {
    const { boards: _, ...config } = x01([1, 1]);
    const g = twoHomes(config, { matches: undefined });
    const a = g.camera(undefined, "a");
    for (const at of DARTS) a.sees(...at);
    a.sees(-30, 95);
    g.ann.next();
    a.watches();
    expect(g.ann.state()).not.toHaveProperty("dartsLeft");
    expect(g.ann.state()).not.toHaveProperty("fourthDarts");
  });
});
