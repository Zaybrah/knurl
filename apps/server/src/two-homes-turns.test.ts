/** A turn goes over by itself when the next player is at the other board, and comes back when it wasn't full after all. */
import type { Segment } from "@knurl/rules";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { twoHomes, x01 } from "./cameras/two-homes-setup";
import { FULL_TURN_MS } from "./hub";

type Game = ReturnType<typeof twoHomes>;
const tap = (home: Game["ann"], ...segments: Segment[]) => {
  for (const segment of segments) home.queue({ type: "throw", dart: { segment } });
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("a turn goes over by itself", () => {
  it.each([
    ["after the third dart", 9999, (g: Game) => tap(g.ann, "S1", "S5", "S20")],
    ["after a bust", 41, (g: Game) => tap(g.ann, "T20")],
    ["after a total", 9999, (g: Game) => g.ann.queue({ type: "visit", visit: { total: 60, darts: 3 } })],
  ])("%s, when the other board is up next", (_name, start, play) => {
    const g = twoHomes(x01([1, 2], start));
    play(g);
    g.clock.now += FULL_TURN_MS - 1;
    expect(g.up()).toBe("Ann");
    g.clock.now += 1;
    expect(g.up()).toBe("Bob");
    expect(g.bob.state().game!.summary.turnIndex).toBe(1);
    expect(g.bob.state().cause).toBeUndefined();
    // Nothing goes over that isn't full.
    g.clock.now += 60_000;
    tap(g.bob, "S1", "S5");
    g.clock.now += 60_000;
    expect(g.up()).toBe("Bob");
  });

  it("not when the next player is at the same board, nor after a leg", () => {
    const g = twoHomes(x01([1, 1, 2]));
    tap(g.ann, "S1", "S5", "S20");
    g.clock.now += 60_000;
    expect(g.up()).toBe("Ann");
    const leg = twoHomes({ ...x01([1, 2], 40), legs: 2 });
    tap(leg.ann, "D20");
    leg.clock.now += 60_000;
    expect(leg.turns()).toEqual(["D20"]);
  });

  it("the time begins again when a dart in it changes", () => {
    const g = twoHomes(x01([1, 2]));
    tap(g.ann, "S1", "S5", "S20");
    g.clock.now += FULL_TURN_MS - 100;
    g.ann.send({ type: "correct", turn: 0, index: 2, dart: { segment: "T20" } });
    g.clock.now += FULL_TURN_MS - 100;
    expect(g.up()).toBe("Ann");
    g.clock.now += 100;
    expect([g.up(), g.turns()]).toEqual(["Bob", ["S1 S5 T20", ""]]);
  });

  it("a Next that crosses it changes nothing, and isn't an error", () => {
    const g = twoHomes(x01([1, 2]));
    tap(g.ann, "S1", "S5", "S20");
    const then = g.ann.expected();
    g.clock.now += FULL_TURN_MS;
    expect(g.ann.queue({ type: "takeout" }, then)).toBe("waits");
    expect(g.ann.errors()).toEqual([]);
    expect(g.up()).toBe("Bob");
    // One for Bob's turn is still not hers to press.
    expect(g.ann.next()).toBe("turn-closed");
  });

  it("a Next for a turn at the same board is still refused when somebody was first", () => {
    const g = twoHomes(x01([1, 1, 2]));
    const then = g.ann.expected();
    g.ann.next();
    expect(g.ann.queue({ type: "takeout" }, then)).toBe("game-moved");
  });

  it("begins again after a restart, and two servers end it once", () => {
    const errors: unknown[] = [];
    const g = twoHomes(x01([1, 2]), { onTimerError: (e) => errors.push(e) });
    tap(g.ann, "S1", "S5", "S20");
    g.clock.now += FULL_TURN_MS - 100;
    g.restart();
    const ann = g.join("remote", 1);
    // The first server still has its devices.
    g.clock.now += 100;
    expect(g.turns()).toEqual(["S1 S5 S20", ""]);
    g.clock.now += FULL_TURN_MS;
    expect(g.turns()).toEqual(["S1 S5 S20", ""]);
    expect(ann.state().game!.summary.turnIndex).toBe(1);
    expect(errors).toEqual([]);
  });

  it("not in a game that has all its turns: that is no fault, and Next says it", () => {
    const errors: unknown[] = [];
    const g = twoHomes(x01([1, 2]), { maxGameTurns: 1, onTimerError: (e) => errors.push(e) });
    tap(g.ann, "S1", "S5", "S20");
    g.clock.now += 60_000;
    expect([g.up(), errors]).toEqual(["Ann", []]);
    expect(g.ann.next()).toBe("game-too-long");
  });

  it("tells when something is wrong, and doesn't stop the server", () => {
    const errors: unknown[] = [];
    const g = twoHomes(x01([1, 2]), { onTimerError: (e) => errors.push(e) });
    tap(g.ann, "S1", "S5", "S20");
    g.breakStore();
    g.clock.now += FULL_TURN_MS;
    expect(errors).toHaveLength(1);
  });

  it("and the cameras there know again whose darts they see", () => {
    const g = twoHomes(x01([1, 2, 1, 2]));
    const a = g.camera(1, "a");
    g.ann.next();
    // Ann or Cas threw a whole visit while Bob was up. So who throws next is anybody's guess.
    for (const x of [-100, 0, 100]) {
      a.sees(x, 20);
      g.clock.now += 3000;
    }
    a.seesOut();
    g.bob.next();
    expect([g.up(), a.sees(0, -103)]).toEqual(["Cas", "late"]);
    tap(g.ann, "S1", "S5", "S20");
    g.clock.now += FULL_TURN_MS;
    expect(g.up()).toBe("Dan");
    a.seesOut();
    g.bob.next();
    expect([g.up(), a.sees(0, -103)]).toEqual(["Ann", "changed"]);
  });

  it("begins again when everybody was gone for a moment", () => {
    const g = twoHomes(x01([1, 2]));
    tap(g.ann, "S1", "S5", "S20");
    g.ann.leave();
    g.bob.leave();
    g.clock.now += 60_000;
    expect(g.up()).toBe("Ann");
    const bob = g.join("remote", 2);
    g.clock.now += FULL_TURN_MS;
    expect(g.up()).toBe("Bob");
    expect(bob.state().game!.summary.turnIndex).toBe(1);
  });
});

describe("a turn that somebody took back", () => {
  const taken = () => {
    const g = twoHomes(x01([1, 2]));
    tap(g.ann, "S1", "S5", "S20");
    g.clock.now += FULL_TURN_MS;
    g.ann.send({ type: "undo" });
    g.clock.now += 60_000;
    expect([g.up(), g.bob.state().waitsForNext]).toEqual(["Ann", 0]);
    return g;
  };

  it("waits for Next", () => {
    const g = taken();
    expect(g.join("scoreboard", 1).state().waitsForNext).toBe(0);
    expect(g.ann.next()).toBe("changed");
    expect([g.up(), g.ann.state().waitsForNext]).toEqual(["Bob", undefined]);
  });

  it("goes over again once a dart in it changes", () => {
    const g = taken();
    g.ann.send({ type: "correct", turn: 0, index: 0, dart: { segment: "T1" } });
    expect(g.ann.state().waitsForNext).toBeUndefined();
    g.clock.now += FULL_TURN_MS;
    expect(g.up()).toBe("Bob");
  });

  it("isn't the same as a win that somebody corrects: that turn goes over by itself", () => {
    const g = twoHomes({ ...x01([1, 2], 40), legs: 2 });
    tap(g.ann, "S1", "S1", "D19");
    g.ann.next();
    g.ann.send({ type: "correct", turn: 0, index: 2, dart: { segment: "S19" } });
    expect([g.up(), g.turns(), g.ann.state().waitsForNext]).toEqual(["Ann", ["S1 S1 S19"], undefined]);
    g.clock.now += FULL_TURN_MS;
    expect(g.up()).toBe("Bob");
  });

  it("a second undo takes its last dart out, and the next one completes it as always", () => {
    const g = taken();
    g.ann.send({ type: "undo" });
    expect([g.turns(), g.ann.state().waitsForNext]).toEqual([["S1 S5"], undefined]);
    tap(g.ann, "S20");
    g.clock.now += FULL_TURN_MS;
    expect(g.up()).toBe("Bob");
  });
});

describe("a dart that wasn't one gives the turn back", () => {
  const over = (start: number, ...segments: Segment[]) => {
    const g = twoHomes(x01([1, 2], start));
    tap(g.ann, ...segments);
    g.clock.now += FULL_TURN_MS;
    expect(g.up()).toBe("Bob");
    return g;
  };

  it("with room for the real third dart", () => {
    const g = over(9999, "S1", "S5", "S20");
    g.ann.send({ type: "remove", turn: 0, index: 1 });
    expect([g.up(), g.turns()]).toEqual(["Ann", ["S1 S20"]]);
    expect(g.ann.state().cause).toMatchObject({ command: { type: "undo" }, noDart: { segment: "S5" } });
    // On Bob's board there can be a real dart in that place.
    expect(g.bob.state().cause).toMatchObject({ command: { type: "undo" } });
    expect(g.bob.state().cause).not.toHaveProperty("noDart");
    g.clock.now += 60_000;
    expect(g.up()).toBe("Ann");
  });

  it("not once the other home has thrown", () => {
    const g = over(9999, "S1", "S5", "S20");
    tap(g.bob, "T20");
    g.ann.send({ type: "remove", turn: 0, index: 1 });
    expect([g.up(), g.turns()]).toEqual(["Bob", ["S1 MISS S20", "T20"]]);
  });

  it("not when somebody ended that turn with fewer darts", () => {
    const g = twoHomes(x01([1, 2]));
    tap(g.ann, "S1", "S5");
    g.ann.next();
    g.ann.send({ type: "remove", turn: 0, index: 1 });
    expect([g.up(), g.turns()]).toEqual(["Bob", ["S1 MISS", ""]]);
  });

  it("not with somebody else up at the same board", () => {
    const g = twoHomes(x01([1, 1, 2]));
    tap(g.ann, "S1", "S5", "S20");
    g.ann.next();
    g.ann.send({ type: "remove", turn: 0, index: 1 });
    expect([g.up(), g.turns()]).toEqual(["Bob", ["S1 MISS S20", ""]]);
  });

  it("nor does another score, unless it was no bust", () => {
    const g = over(9999, "S1", "S5", "S20");
    g.ann.send({ type: "correct", turn: 0, index: 1, dart: { segment: "T5" } });
    expect([g.up(), g.turns()]).toEqual(["Bob", ["S1 T5 S20", ""]]);
    const bust = over(41, "T20");
    bust.ann.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S20" } });
    expect([bust.up(), bust.turns()]).toEqual(["Ann", ["S20"]]);
  });

  it("also when the fault was in an earlier turn, and this one was no bust", () => {
    const g = twoHomes(x01([1, 2], 61));
    tap(g.ann, "S20", "S1", "S1");
    g.ann.next();
    g.bob.next();
    tap(g.ann, "S20", "S20");
    g.clock.now += FULL_TURN_MS;
    expect(g.up()).toBe("Bob");
    g.ann.send({ type: "correct", turn: 0, index: 0, dart: { segment: "S1" } });
    expect([g.up(), g.turns()]).toEqual(["Ann", ["S1 S1 S1", "", "S20 S20"]]);
  });

  it("but a dart that isn't there is still an error", () => {
    const g = twoHomes(x01([1, 2]));
    g.ann.send({ type: "remove", turn: 0, index: 0 });
    expect(g.ann.errors()).toMatchObject([{ code: "no-such-dart" }]);
  });

  it.each([0, 1, 2])("and a camera that starts again doesn't count it again: number %i", (index) => {
    const g = twoHomes(x01([1, 2]));
    const a = g.camera(1, "a");
    const spots = [
      [0, -100],
      [0, 100],
    ].toSpliced(index, 0, [90, 0]) as [number, number][];
    for (const at of spots) {
      a.sees(...at);
      g.clock.now += 1000;
    }
    g.clock.now += FULL_TURN_MS;
    expect(g.up()).toBe("Bob");
    g.ann.send({ type: "remove", turn: 0, index });
    const before = g.turns();
    a.leave();
    const again = g.camera(1, "a2");
    for (const at of spots) expect(again.sees(...at)).not.toBe("changed");
    expect([g.up(), g.turns()]).toEqual(["Ann", before]);
    expect(again.sees(-90, 0)).toBe("changed");
  });

  it("also when a camera ended it, and then that doesn't end it again", () => {
    const g = twoHomes(x01([1, 2]));
    const a = g.camera(1, "a");
    for (const y of [-100, -130, 100]) a.sees(0, y);
    a.seesOut();
    expect(g.up()).toBe("Bob");
    g.ann.send({ type: "remove", turn: 0, index: 2 });
    g.clock.now += 60_000;
    a.watches();
    expect(g.up()).toBe("Ann");
    expect(a.sees(60, 60)).toBe("changed");
  });
  it("and the camera there counts the real third dart", () => {
    const g = twoHomes(x01([1, 2]));
    const a = g.camera(1, "a");
    for (const y of [-100, -130, 100]) a.sees(0, y);
    g.clock.now += FULL_TURN_MS;
    expect(g.up()).toBe("Bob");
    g.ann.send({ type: "remove", turn: 0, index: 2 });
    g.clock.now += 3000;
    expect(a.sees(40, 40)).toBe("changed");
    g.clock.now += FULL_TURN_MS;
    expect(g.up()).toBe("Bob");
    // Her darts come out in his turn, and end nothing.
    expect(a.seesOut()).toBe("late");
    expect([g.up(), g.log().turns.length]).toEqual(["Bob", 2]);
  });
});
