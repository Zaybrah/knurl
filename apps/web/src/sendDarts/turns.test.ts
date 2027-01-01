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
function phone({ turn = 1 } = {}) {
  let at = 0;
  let now: Grey = grey([]);
  let sharp = 1;
  const did: string[] = [];
  const names = new Map<Shot, string>();
  const turns = new Turns(
    {
      grey: () => now,
      shoot: () => {
        const made = { sharp };
        names.set(made, String(at));
        return made;
      },
      empty: () => void did.push("empty"),
      // The one from before somebody came is older than the newest.
      kept: (t, s, instead) =>
        void did.push(`${instead ? "instead" : "kept"} ${t}${at - Number(names.get(s)) > 700 ? " aside" : ""}`),
      sound: (of) => void did.push(`sound ${of}`),
      over: (t) => void did.push(`over ${t}`),
    },
    turn,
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
    sharp: (next: number) => void (sharp = next),
    for(
      seconds: number,
      darts: readonly number[],
      o: { sees?: readonly number[]; hand?: boolean; x?: number; found?: boolean; size?: number } = {},
    ) {
      did.length = 0;
      for (const end = at + seconds * 1000; at < end;) {
        at += 120;
        now = grey(darts, o.hand ? [20, 90, 150, 50][arm++ % 4] : -1);
        turns.tick(at);
        if (++n % 3 === 0) turns.look(result(o.sees ?? darts, o.x ?? 0, (o.found ?? true) && !o.hand, o.size ?? 1), at);
      }
      return [...did];
    },
  };
}

it("takes the empty board once, and then goes from turn to turn by itself", () => {
  const p = phone();
  expect(p.for(4, [])).toEqual(["empty"]);
  expect(p.turns.get()).toEqual({ is: "throws", ready: true });
  expect(p.for(3, [0])).toEqual(["kept 1", "sound picture"]);
  expect(p.for(5, [0, 1])).toEqual(["kept 1", "sound picture"]);
  p.for(1, [0, 1], { hand: true });
  const out = p.for(5, []);
  // The last one from before somebody came, and then the next turn. No other picture of the empty board.
  expect(out).toEqual(["instead 1 aside", "sound turn", "over 1"]);
  expect(p.turns.turn).toBe(2);
  p.for(3, []);
  expect(p.for(3, [2])).toEqual(["kept 2", "sound picture"]);
});

it("says that the next dart can come only when there is a picture of this one", () => {
  const p = phone();
  p.for(4, []);
  p.for(0.5, [0]);
  expect(p.turns.get()).toEqual({ is: "throws", ready: false });
  p.for(3, [0]);
  expect(p.turns.get()).toEqual({ is: "throws", ready: true });
});

it("keeps the second try only when it's sharper", () => {
  const p = phone();
  p.for(4, []);
  p.sharp(1);
  p.for(1.3, [0]);
  p.sharp(3);
  expect([...p.for(2, [0])].filter((d) => d.startsWith("instead")).length).toBeLessThanOrEqual(1);
});

it("asks to take the darts out first, and goes on when somebody says that there are none", () => {
  const p = phone();
  expect(p.for(5, [], { sees: [0] })).toEqual([]);
  expect(p.turns.get()).toEqual({ is: "waits", darts: true });
  p.turns.isEmpty();
  expect(p.for(2, [], { sees: [0] })).toEqual(["empty"]);
  expect(p.for(3, [1], { sees: [0, 1] })).toEqual(["kept 1", "sound picture"]);
});

it("keeps the last picture with all darts when somebody presses Next turn", () => {
  const p = phone();
  p.for(4, []);
  p.for(4, [0]);
  // Nothing saw the second one.
  p.turns.end();
  expect(p.turns.turn).toBe(2);
  expect(p.for(0.1, [0])).toEqual([]);
  expect(p.turns.get().is).toBe("waits");
});

it("says that the board isn't in view, with a sound, and goes on with the same turn", () => {
  const p = phone();
  p.for(4, []);
  p.for(3, [0]);
  expect(p.for(4, [0], { found: false })).toEqual([]);
  expect(p.for(4, [0], { found: false })).toEqual(["sound lost"]);
  expect(p.turns.get()).toEqual({ is: "lost", was: "throws" });
  p.for(2, [0]);
  expect(p.turns.get()).toEqual({ is: "throws", ready: true });
  expect(p.turns.turn).toBe(1);
});

it("goes on with the same turn when the camera gives a smaller picture", () => {
  const p = phone();
  p.for(4, []);
  p.for(3, [0]);
  expect(p.for(4, [0], { size: 0.5 })).toEqual([]);
  expect(p.for(3, [0, 1], { size: 0.5 })).toEqual(["kept 1", "sound picture"]);
  p.for(1, [0, 1], { hand: true, size: 0.5 });
  expect(p.for(5, [], { size: 0.5 })).toContain("over 1");
});

it("cuts out another square once the phone stands somewhere else", () => {
  const p = phone();
  p.for(4, []);
  p.for(3, [0]);
  // One picture of what is in it now, because somebody can have thrown meanwhile.
  expect(p.for(4, [0], { x: 90 })).toEqual(["kept 1", "sound picture"]);
  expect(p.for(3, [0, 1], { x: 90 })).toEqual(["kept 1", "sound picture"]);
  p.for(1, [0, 1], { hand: true });
  expect(p.for(6, [], { x: 90 })).not.toContain("over 1");
  // Before the first dart it only looks at the empty board again.
  const q = phone();
  q.for(4, []);
  expect(q.for(5, [], { x: 90 })).toEqual([]);
  expect(q.turns.get()).toEqual({ is: "throws", ready: true });
});
