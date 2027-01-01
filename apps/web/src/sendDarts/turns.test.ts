import type { DetectionResult } from "@knurl/detector-onnx";
import { expect, it } from "vitest";
import { SIDE, type Grey } from "./change";
import { Turns, type Shot } from "./turns";

/** A plain board with blocks on it: where a dart is, a few of them are lighter. What the watch sees is tested there. */
function grey(darts: readonly number[], hand = -1): Grey {
  const out = new Float32Array(SIDE * SIDE);
  for (let y = 0; y < SIDE; y++)
    for (let x = 0; x < SIDE; x++) {
      const at = y * SIDE + x;
      out[at] = ((x >> 4) + (y >> 4)) % 2 ? 60 : 170;
      for (const d of darts) if (x >= 60 + 30 * d && x < 66 + 30 * d && y >= 90 && y < 130) out[at] = 250;
      if (hand >= 0 && x >= hand && x < hand + 80 && y > 100 && y < 190) out[at] = 120;
    }
  return out;
}

/** Everything that the page does for it, written down. */
function phone({ turn = 1, doubts = false } = {}) {
  let at = 0;
  let now: Grey = grey([]);
  let sharp = 1;
  let side = 1;
  const did: string[] = [];
  const names = new Map<Shot, string>();
  const turns = new Turns(
    {
      grey: () => now,
      shoot: () => {
        const made = { sharp, side };
        names.set(made, String(at));
        return made;
      },
      empty: (t) => void did.push(`empty ${t}`),
      // The one from before somebody came is older than the newest.
      kept: (t, s, instead) =>
        void did.push(`${instead ? "instead" : "kept"} ${t}${at - Number(names.get(s)) > 700 ? " aside" : ""}`),
      sound: (of) => void did.push(`sound ${of}`),
      over: (t) => void did.push(`over ${t}`),
    },
    turn,
    doubts ? 0 : null,
    doubts ? "again" : null,
  );
  const result = (darts: readonly number[], x: number, boardFound: boolean, size: number) => {
    const point = (px: number, py: number) => ({ x: size * (px + x), y: size * py, confidence: 0.9 });
    const tip = (d: number) => ({ boardX: -90 + 40 * d, boardY: -20 });
    return {
      ...{ boardFound, frame: { width: 1920 * size, height: 1080 * size }, others: [] },
      calibration: [point(960, 300), point(960, 780), point(720, 540), point(1200, 540)],
      darts: boardFound ? darts.map(tip) : [],
    } as unknown as DetectionResult;
  };
  let n = 0;
  let arm = 0;
  return {
    turns,
    now: () => at,
    sharp: (next: number) => void (sharp = next),
    for(
      seconds: number,
      darts: readonly number[],
      o: { sees?: readonly number[]; hand?: boolean; x?: number; found?: boolean; size?: number; looks?: boolean } = {},
    ) {
      did.length = 0;
      for (const end = at + seconds * 1000; at < end;) {
        at += 120;
        side = o.size ?? 1;
        now = grey(darts, o.hand ? [20, 90, 150, 50][arm++ % 4] : -1);
        turns.tick(at);
        if (++n % 3 === 0 && o.looks !== false)
          turns.look(result(o.sees ?? darts, o.x ?? 0, (o.found ?? true) && !o.hand, o.size ?? 1), at);
      }
      return [...did];
    },
  };
}
const ONE = (turn: number) => [`kept ${turn}`, "sound picture"];
const waits = { is: "waits", darts: false, doubts: false, broke: null, said: false };

it("takes the empty board before each turn, and goes from turn to turn by itself", () => {
  const p = phone();
  expect(p.for(4, [])).toEqual(["empty 1"]);
  expect(p.turns.get()).toEqual({ is: "throws", ready: true });
  expect(p.for(4, [0])).toEqual(ONE(1));
  expect(p.for(6, [0, 1])).toEqual(ONE(1));
  p.for(1, [0, 1], { hand: true });
  // The last one from before somebody came, and then the next turn.
  expect(p.for(6, [])).toEqual(["sound turn", "instead 1 aside", "over 1", "empty 2"]);
  expect(p.turns.turn).toBe(2);
  expect(p.for(3, [2])).toEqual(ONE(2));
});

it("says that the next dart can come only when there is a picture of this one", () => {
  const p = phone();
  p.for(4, []);
  p.for(0.5, [0]);
  expect(p.turns.get()).toEqual({ is: "throws", ready: false });
  p.for(3, [0]);
  expect(p.turns.get()).toEqual({ is: "throws", ready: true });
});

it("tries a picture three times more, and keeps the sharpest", () => {
  const p = phone();
  p.for(4, []);
  p.for(1.3, [0]);
  p.sharp(3);
  expect(p.for(3, [0]).filter((d) => d === "instead 1")).toHaveLength(1);
  const q = phone();
  q.for(4, []);
  q.for(1.3, [0]);
  for (let sharp = 2; sharp < 12; sharp++) {
    q.sharp(2 ** sharp);
    q.for(0.36, [0]);
  }
  expect(q.for(0.1, [0])).toEqual([]);
});

it("asks to take the darts out first, and goes on when somebody says that there are none", () => {
  const p = phone();
  expect(p.for(5, [], { sees: [0] })).toEqual([]);
  expect(p.turns.get()).toEqual({ ...waits, darts: true });
  p.turns.isEmpty();
  // At once: that there are darts isn't true any more. It only waits until nothing moves.
  expect(p.turns.get()).toEqual({ ...waits, said: true });
  expect(p.for(4, [], { hand: true })).toEqual([]);
  expect(p.turns.get()).toEqual({ ...waits, said: true });
  expect(p.for(2, [], { sees: [0] })).toEqual(["empty 1"]);
  expect(p.for(3, [1], { sees: [0, 1] })).toEqual(ONE(1));
});

it("keeps the last picture when somebody presses Next turn, and waits until the board was emptied", () => {
  const p = phone();
  p.for(4, []);
  p.for(4, [0]);
  p.turns.next();
  expect(p.turns.turn).toBe(2);
  // The model misses the one that is still in it. That's no empty board for the next turn.
  expect(p.for(5, [0], { sees: [] })).toEqual([]);
  expect(p.turns.get()).toEqual({ ...waits, doubts: true, broke: "kept" });
  p.for(1, [0], { hand: true });
  expect(p.for(4, [])).toEqual(["empty 2", "sound turn"]);
});

it("skips no turn that hasn't begun, and asks for an empty board after one in which nothing was seen", () => {
  const p = phone({ turn: 2, doubts: true });
  p.for(4, [0], { sees: [] });
  p.turns.next();
  expect([p.turns.turn, p.turns.get()]).toEqual([2, { ...waits, doubts: true, broke: "again" }]);
  p.turns.isEmpty();
  expect(p.for(2, [])).toEqual(["empty 2", "sound turn"]);
  // A dart that neither of the two notices.
  p.turns.next();
  expect(p.turns.turn).toBe(3);
  expect(p.for(4, [])).toEqual([]);
  expect(p.turns.get()).toEqual({ ...waits, doubts: true });
  p.for(1, [], { hand: true });
  expect(p.for(4, [])).toEqual(["empty 3"]);
  // Nobody was there yet, and the camera stops.
  p.turns.interrupted(p.now());
  p.for(11, [], { looks: false });
  p.turns.next();
  expect([p.turns.turn, p.turns.get()]).toEqual([3, { is: "stopped" }]);
});

it("knows whether darts can still be in the board when somebody goes away from it", () => {
  const p = phone();
  p.for(4, []);
  // Nothing was seen, and that says nothing.
  expect(p.turns.isUnsure).toBe(true);
  p.for(3, [0]);
  expect(p.turns.isUnsure).toBe(true);
  p.for(1, [0], { hand: true });
  for (let i = 0; i < 40 && p.turns.turn === 1; i++) p.for(0.24, []);
  expect([p.turns.turn, p.turns.isUnsure]).toEqual([2, false]);
  p.for(4, []);
  p.for(3, [0]);
  p.turns.next();
  expect([p.turns.turn, p.turns.isUnsure]).toEqual([3, true]);
});

it("says that the board isn't in view, and ends the turn with what it has", () => {
  const p = phone();
  p.for(4, []);
  p.for(3, [0]);
  expect(p.for(4, [0], { found: false })).toEqual([]);
  expect(p.for(4, [0], { found: false })).toEqual(["sound lost"]);
  expect(p.turns.get()).toEqual({ is: "lost" });
  expect(p.for(2, [0], { sees: [] })).toContain("over 1");
  expect(p.turns.get()).toMatchObject({ doubts: true, broke: "kept" });
});

it("doesn't take a smaller picture for a sharper one", () => {
  const p = phone();
  p.for(4, []);
  expect(p.for(1.3, [0])).toEqual(ONE(1));
  p.sharp(9);
  expect(p.for(3, [0], { size: 0.5 })).toEqual([]);
});

it("keeps the larger picture beside the last one when that is smaller", () => {
  for (const [size, kept] of [
    [1, "instead 1 aside"],
    [0.5, "kept 1 aside"],
  ] as const) {
    const p = phone();
    p.for(4, []);
    p.for(3, [0]);
    p.for(4, [0], { size });
    p.for(1, [0], { hand: true, size });
    expect(p.for(6, [], { size })).toEqual(["sound turn", kept, "over 1", "empty 2"]);
  }
});

it("goes on with the same turn when the camera gives a smaller picture", () => {
  const p = phone();
  p.for(4, []);
  p.for(3, [0]);
  expect(p.for(4, [0], { size: 0.5 })).toEqual([]);
  expect(p.for(3, [0, 1], { size: 0.5 })).toEqual(ONE(1));
  p.for(1, [0, 1], { hand: true, size: 0.5 });
  expect(p.for(5, [], { size: 0.5 })).toContain("over 1");
});

it("puts nothing in a turn any more after the phone was bumped, and begins one without pictures again", () => {
  const p = phone();
  p.for(4, []);
  p.for(3, [0]);
  const bumped = p.for(5, [0, 1], { x: 90, sees: [] });
  expect(bumped.filter((d) => d !== "instead 1 aside")).toEqual(["over 1"]);
  expect(p.turns.get()).toEqual({ ...waits, doubts: true, broke: "kept" });
  p.for(1, [0, 1], { hand: true, x: 90 });
  expect(p.for(5, [], { x: 90 })).toEqual(["empty 2", "sound turn"]);

  const q = phone();
  q.for(4, []);
  expect(q.for(5, [], { x: 90 })).toEqual([]);
  expect([q.turns.turn, q.turns.get()]).toEqual([1, { ...waits, doubts: true, broke: "again" }]);
  q.turns.isEmpty();
  expect(q.for(2, [], { x: 90 })).toEqual(["empty 1", "sound turn"]);
});

it("doesn't put a new dart with those that somebody is taking out", () => {
  const p = phone();
  p.for(4, []);
  p.for(3, [0, 1]);
  p.for(1, [0, 1], { hand: true });
  p.for(1, []);
  expect(p.for(3, [2]).filter((d) => d !== "instead 1 aside")).toEqual(["over 1"]);
  // That one has to come out first: there's no picture of the board without it.
  expect(p.for(4, [2], { sees: [] })).toEqual([]);
  expect(p.turns.get()).toMatchObject({ doubts: true, broke: "kept" });
});

it("says so when the camera stops, and ends the turn when it was away", () => {
  const p = phone();
  p.for(4, []);
  p.for(3, [0]);
  const stopped = p.for(11, [0], { looks: false });
  expect(stopped.filter((d) => d !== "instead 1 aside")).toEqual(["sound lost", "over 1"]);
  expect([p.turns.get(), p.turns.broke]).toEqual([{ is: "stopped" }, "kept"]);
  // It gives pictures again by itself.
  p.for(2, [0], { sees: [] });
  expect(p.turns.get()).toEqual({ ...waits, doubts: true, broke: "kept" });

  // The page was away for a moment, such as for a call.
  const q = phone();
  q.for(4, []);
  q.turns.interrupted(q.now());
  expect(q.turns.broke).toBe("again");
  expect(q.for(4, [0], { sees: [] })).toEqual([]);
  expect([q.turns.turn, q.turns.get()]).toEqual([1, { ...waits, doubts: true, broke: "again" }]);
});

it("doesn't trust an empty board after a reload in the middle of a turn", () => {
  const p = phone({ turn: 2, doubts: true });
  expect(p.for(5, [0], { sees: [] })).toEqual([]);
  expect(p.turns.get()).toEqual({ ...waits, doubts: true, broke: "again" });
  p.turns.isEmpty();
  expect(p.for(2, [])).toEqual(["empty 2", "sound turn"]);
});
