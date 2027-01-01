import { describe, expect, it } from "vitest";
import { changes, meanOf, movement, SIDE, type Grey } from "./change";
import { Stillness, TurnWatch, type Tip } from "./turnWatch";

/** Dots for one mm: the double ring (170 mm) is 58% of the picture. */
const MM = (0.58 * SIDE) / 340;

interface Dart {
  /** Where its point is, in mm from the bull. */
  x: number;
  y: number;
  /** Which way the rest of it hangs, in degrees, and how long that looks from here. */
  turned?: number;
  length?: number;
  /** How light the barrel and the flight are. */
  grey?: number;
}
interface Scene {
  darts?: Dart[];
  /** A lamp: how much lighter the left side gets. */
  lamp?: number;
  /** Everything is so much lighter or darker. */
  light?: number;
  /** The soft shadow of somebody, from this x on. */
  shadow?: number;
  /** A hand or an arm from the right, up to this x in mm. */
  hand?: number;
  /** The phone trembles, in dots. */
  dx?: number;
  dy?: number;
}

let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const noise = () => (random() + random() - 1) * 11;

const ring = (r: number, at: number, half: number) => Math.abs(r - at) < half;
/** An old board: dark and light beds, coloured rings, wires, worn places, and a dark surround on a light wall. */
function bare(x: number, y: number): number {
  const r = Math.hypot(x, y);
  const turn = ((Math.atan2(y, x) * 180) / Math.PI + 369) % 360;
  const bed = Math.floor(turn / 18) % 2;
  const worn = 10 * Math.sin(x / 9) * Math.cos(y / 7);
  if (r > 225) return r > 300 ? 190 : 45;
  if (r > 170) return 25;
  const wire = Math.abs((turn % 18) - 9) > 9 - 50 / Math.max(r, 30) && r > 16;
  if (wire || ring(r, 170, 1) || ring(r, 107, 1) || ring(r, 16, 1)) return 150;
  if (r < 6.5) return 70;
  if (r < 16) return 90;
  if (ring(r, 166, 4) || ring(r, 103, 4)) return bed ? 75 : 95;
  return (bed ? 45 : 175) + worn;
}
function near(d: Dart, x: number, y: number): number | null {
  const { turned = 200, length = 75, grey = 130 } = d;
  const a = (turned * Math.PI) / 180;
  const [along, aside] = [
    (x - d.x) * Math.cos(a) + (y - d.y) * Math.sin(a),
    Math.abs((y - d.y) * Math.cos(a) - (x - d.x) * Math.sin(a)),
  ];
  if (along < 0 || along > length) return null;
  const part = along / length;
  return aside < (part < 0.25 ? 1.2 : part < 0.65 ? 3.5 : 16 * (part - 0.55)) ? grey : null;
}
/** Nine places for each dot, as in a large picture that is made small. They are drawn once. */
const FINE = 3 * SIDE;
const inMm = (n: number) => ((n + 0.5) / 3 - 0.5 - SIDE / 2) / MM;
const board = Float32Array.from({ length: FINE * FINE }, (_, i) => bare(inMm(i % FINE), inMm(Math.floor(i / FINE))));
function seen(s: Scene, x: number, y: number, v: number): number {
  for (const d of s.darts ?? []) {
    if (Math.abs(x - d.x) > 100 || Math.abs(y - d.y) > 100) continue;
    if (near(d, x - 14, y - 10) !== null) v *= 0.72;
    v = near(d, x, y) ?? v;
  }
  v *= (s.light ?? 1) * (1 + (s.lamp ?? 0) * (0.5 - x / 600));
  if (s.shadow !== undefined) v *= 1 - 0.3 / (1 + Math.exp((s.shadow - x) / 25));
  const isHand = s.hand !== undefined && x > s.hand && Math.abs(y - 20) < 45 + 12 * Math.sin(x / 15);
  return Math.min(255, isHand ? 165 + 15 * Math.sin(y / 8) : v);
}
const drawn = new Map<string, Grey>();
function sharp(s: Scene): Grey {
  const key = JSON.stringify(s);
  let out = drawn.get(key);
  if (out) return out;
  out = new Float32Array(SIDE * SIDE);
  const [dx, dy] = [Math.round(3 * (s.dx ?? 0)), Math.round(3 * (s.dy ?? 0))];
  for (let j = 0; j < FINE; j++)
    for (let i = 0; i < FINE; i++) {
      const [u, v] = [i - dx, j - dy];
      const under = board[Math.min(FINE - 1, Math.max(0, v)) * FINE + Math.min(FINE - 1, Math.max(0, u))]!;
      out[Math.floor(j / 3) * SIDE + Math.floor(i / 3)]! += seen(s, inMm(u), inMm(v), under) / 9;
    }
  drawn.set(key, out);
  return out;
}
const grain = Float32Array.from({ length: SIDE * SIDE + 50_000 }, noise);
/** `trembles`: everything is so much of a dot further to the right. */
function picture(s: Scene = {}, trembles = 0): Grey {
  const [all, from] = [sharp(s), Math.floor(50_000 * random())];
  const out = new Float32Array(all.length);
  for (let i = 0; i < out.length; i++) {
    const v = all[i]! + trembles * (all[i > 0 ? i - 1 : 0]! - all[i]!) + grain[from + i]!;
    out[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return out;
}
/** As the watch compares them. */
const calm = (s: Scene = {}): Grey => meanOf([picture(s), picture(s), picture(s), picture(s)]);

/** A turn, second by second. `sees`: which darts the model sees. Every 120 ms a picture, and every 360 ms a look. */
function turn({
  sees = () => true,
  drawn = () => true,
  print = [],
}: {
  sees?: (d: Dart) => boolean;
  /** Something that isn't there, but that the model can see. */
  drawn?: (d: Dart) => boolean;
  print?: Tip[];
} = {}) {
  let at = 1000;
  const still = new Stillness();
  while (!still.now()) still.add(picture(), (at += 120));
  const watch = new TurnWatch({ grey: still.now()!, tips: print }, still, at);
  const said: string[] = [];
  let n = 0;
  return {
    said,
    watch,
    /** So many seconds of this. */
    for(seconds: number, scene: Scene | (() => Scene), { boardFound = true, weak = [] as Dart[], kept = false } = {}) {
      said.length = 0;
      for (const end = at + 1000 * seconds; at < end;) {
        at += 120;
        const s = typeof scene === "function" ? scene() : scene;
        const darts = (s.darts ?? []).filter(drawn);
        watch.picture(picture({ ...s, darts }, 0.2 * random()), at);
        if (++n % 3 > 0) continue;
        const tip = (d: Dart) => ({ boardX: d.x + random(), boardY: d.y + random() });
        const says = watch.look({
          at,
          boardFound: boardFound && s.hand === undefined,
          darts: [...print, ...(s.darts ?? []).filter(sees).map(tip)],
          others: weak.map(tip),
        });
        // However often it tries again: that's tested apart.
        if (says?.is === "take") {
          if (!says.again) said.push("take");
          else if (last(said) !== "again") said.push("again");
        } else if (says && (says.is !== "keep" || kept)) said.push(says.is);
        // Then a new turn begins.
        if (says && says.is !== "take" && says.is !== "keep") break;
      }
      return [...said];
    },
  };
}
const last = (said: string[]) => said.at(-1);
/** Somebody comes, takes something out and goes. */
let arms = 0;
const arm = () => ({ hand: [-60, 20, 60, -20, 100][arms++ % 5]! });

const A: Dart = { x: 5, y: -60 };
const B: Dart = { x: -12, y: -98, turned: 160, grey: 60 };
const C: Dart = { x: 88, y: 40, turned: 250, length: 45, grey: 200 };

describe("what changed", () => {
  it("sees a dart on every kind of bed, from the side and from behind, and none in noise", () => {
    expect(changes(calm(), calm())!.patches).toEqual([]);
    for (const [x, y] of [
      [0, -60],
      [40, -80],
      [0, 0],
      [-103, 0],
      [60, 120],
      [-150, -100],
    ] as const)
      for (const grey of [30, 90, 130, 220])
        for (const [turned, length] of [
          [200, 75],
          [90, 40],
          [320, 25],
        ] as const) {
          // Black on the black surround: nobody sees that one in grey.
          if (grey === 30 && Math.hypot(x, y) > 170) continue;
          // Seen from its end, and as light as what is behind it. Then there's the picture that is kept.
          if (length === 25 && grey < 130) continue;
          const change = changes(calm({ darts: [{ x, y, grey, turned, length }] }), calm())!;
          expect(change.patches.length, `${x}, ${y}, ${grey}, ${turned}`).toBeGreaterThan(0);
        }
  });

  it("sees the same board in other light, and when the phone moved a little", () => {
    for (const scene of [{ light: 0.8 }, { light: 1.15 }, { lamp: 0.4 }, { dx: 1 }, { dx: -2, dy: 3 }, { dx: 0.5 }])
      expect(changes(calm(scene), calm())!.patches, JSON.stringify(scene)).toEqual([]);
    expect(changes(calm({ dx: 12 }), calm())).toBeNull();
  });

  it("knows a hand from a dart by how much moves", () => {
    expect(movement(picture(), picture())).toBeLessThan(0.004);
    expect(movement(picture({ darts: [A] }), picture())).toBeLessThan(0.02);
    expect(movement(picture({ hand: 60 }), picture())).toBeGreaterThan(0.045);
  });
});

describe("a turn", () => {
  it("takes one picture after each dart, and ends when they are out", () => {
    const t = turn();
    expect(t.for(3.2, {})).toEqual([]);
    expect(t.for(2.1, { darts: [A] })).toEqual(["take", "again"]);
    expect(t.for(2.1, { darts: [A, B] })).toEqual(["take", "again"]);
    expect(t.for(3.6, { darts: [A, B, C] })).toEqual(["take", "again"]);
    expect(t.for(1.6, arm)).toEqual([]);
    expect(t.for(3.2, {})[0]).toBe("over");
  });

  it("does the same for darts that the model doesn't see at all", () => {
    const t = turn({ sees: () => false });
    for (const darts of [[A], [A, B], [A, B, C]]) expect(t.for(2.1, { darts })).toEqual(["take", "again"]);
    // It looks empty to the model all the time, also after somebody walked through.
    t.for(1, arm);
    expect(t.for(4, { darts: [A, B, C] })).toEqual([]);
    t.for(1, arm);
    expect(t.for(3.2, {})[0]).toBe("over");
  });

  it("never ends while there is a dart in the board, whoever stands there and however long", () => {
    for (const left of [A, B, C]) {
      const t = turn({ sees: (d) => d !== left });
      t.for(2.1, { darts: [A, B, C] });
      t.for(1.6, arm);
      // Two are out, and the last one waits. No picture of it either.
      expect(t.for(5, { darts: [left] })).toEqual([]);
      t.for(1, arm);
      expect(t.for(3.2, {})[0]).toBe("over");
    }
  });

  it("doesn't end when darts fall out by themselves, and takes the next one", () => {
    const t = turn();
    t.for(2.1, { darts: [A] });
    expect(t.for(3.6, {})).toEqual([]);
    expect(t.for(2.1, { darts: [B] })).toEqual(["take", "again"]);
    // One knocks another one out.
    expect(t.for(2.1, { darts: [C] })).toEqual(["take", "again"]);
    t.for(1, arm);
    expect(t.for(3.2, {})[0]).toBe("over");
  });

  it("never ends without a picture", () => {
    const t = turn();
    t.for(1.6, arm);
    expect(t.for(4, {})).toEqual([]);
  });

  it("takes no picture of a hand that rests, nor of what it leaves for a moment", () => {
    const t = turn();
    t.for(2.1, { darts: [A, B, C] });
    t.for(1, arm);
    expect(t.for(2.1, { darts: [A, B, C], hand: 30 })).toEqual([]);
    t.for(1, arm);
    expect(t.for(1.5, { darts: [B, C] })).toEqual([]);
    t.for(1, arm);
    expect(t.for(1.5, { darts: [C] })).toEqual([]);
    t.for(1, arm);
    expect(t.for(3.2, {})[0]).toBe("over");
  });

  it("goes on by the model when the pixels can't tell, but then only a person ends the turn", () => {
    // As dark as what it's in front of.
    const hidden: Dart = { x: 0, y: 200, grey: 25, length: 1 };
    const t = turn();
    expect(t.for(2.1, { darts: [hidden] })).toEqual(["take", "again"]);
    t.for(1, arm);
    expect(t.for(4, {})).toEqual([]);
  });

  it("doesn't end while the model still sees something weak where a dart was", () => {
    const t = turn();
    t.for(2.1, { darts: [A] });
    t.for(1, arm);
    expect(t.for(3.6, {}, { weak: [A] })).toEqual([]);
    expect(t.for(3.2, {})[0]).toBe("over");
  });

  it("isn't disturbed by something on the board that the model always takes for a dart", () => {
    const t = turn({ print: [{ boardX: 40, boardY: 190 }] });
    expect(t.for(2.1, {})).toEqual([]);
    expect(t.for(2.1, { darts: [A] })).toEqual(["take", "again"]);
    t.for(1, arm);
    expect(t.for(3.2, {})[0]).toBe("over");
  });

  it("takes at most one picture too many of a lamp or a shadow, and keeps seeing the next dart", () => {
    for (const other of [{ lamp: 0.5 }, { light: 0.7 }, { shadow: 60 }]) {
      const t = turn();
      t.for(2.1, { darts: [A] });
      const extra = t.for(3.6, { darts: [A], ...other }).filter((s) => s === "take");
      expect(extra.length, JSON.stringify(other)).toBeLessThanOrEqual(1);
      expect(t.for(2.1, { darts: [A, B], ...other }), JSON.stringify(other)).toContain("take");
      expect(t.for(3.2, { darts: [A, B], ...other }), JSON.stringify(other)).toEqual([]);
    }
  });

  it("takes nothing any more after the phone was moved", () => {
    const t = turn();
    t.for(2.1, { darts: [A] });
    expect(t.for(2.1, { darts: [A, B], dx: 15 })).toEqual(["moved"]);
  });

  it("takes no picture of a dart that comes while somebody takes the others out", () => {
    const t = turn();
    t.for(2.1, { darts: [A, B] });
    t.for(1, arm);
    expect(t.for(1.2, {})).toEqual([]);
    expect(t.for(2.5, { darts: [C] })).toEqual(["mixed"]);
  });

  it("takes no notice of a hand that passes, before the first dart or between two", () => {
    const t = turn();
    for (const darts of [[], [A], [A, B]]) {
      if (darts.length > 0) expect(t.for(2.1, { darts })).toEqual(["take", "again"]);
      t.for(0.6, () => ({ darts, ...arm() }));
      expect(t.for(3.2, { darts })).toEqual([]);
    }
  });

  it("doesn't end a turn when a lamp goes on, and a person ends it when the light stays other", () => {
    for (const on of [{ lamp: 0.6 }, { light: 1.3 }, { light: 0.6, lamp: -0.3 }]) {
      const t = turn({ sees: () => false });
      t.for(2.1, { darts: [A, C] });
      expect(t.for(3.6, { darts: [A, C], ...on }), JSON.stringify(on)).not.toContain("over");
      t.for(1, () => ({ ...on, ...arm() }));
      // One is still in it.
      expect(t.for(3.5, { darts: [C], ...on }), JSON.stringify(on)).not.toContain("over");
    }
  });

  it("isn't over when a dart sags, and takes at most one picture more each time", () => {
    for (const unseen of [true, false]) {
      const t = turn({ sees: () => !unseen });
      t.for(2.1, { darts: [A, B] });
      for (const by of [3, 7, 12]) {
        const extra = t.for(1.6, { darts: [{ ...A, turned: 200 - by }, B] });
        expect(extra).not.toContain("over");
        expect(extra.filter((s) => s === "take").length).toBeLessThanOrEqual(1);
      }
      const sagged = { ...A, turned: 188 };
      expect(t.for(2.1, { darts: [sagged, B] })).not.toContain("take");
      expect(t.for(2.1, { darts: [sagged, B, C] })).toEqual(["take", "again"]);
      t.for(1, arm);
      expect(last(t.for(3.2, {}))).toBe("over");
    }
  });

  it("sees a dart that touches another one, and waits for the last of the two", () => {
    for (const beside of [
      { ...A, x: A.x + 4, turned: 203 },
      { ...A, y: A.y + 5, turned: 196, grey: 90 },
    ]) {
      const t = turn({ sees: () => false });
      expect(t.for(2.1, { darts: [A] })).toEqual(["take", "again"]);
      expect(t.for(2.1, { darts: [A, beside] })).toEqual(["take", "again"]);
      t.for(1, arm);
      expect(t.for(3.5, { darts: [beside] })).toEqual([]);
      t.for(1, arm);
      expect(last(t.for(3.2, {}))).toBe("over");
    }
  });

  it("keeps a picture from before somebody comes, for a dart that nothing saw", () => {
    const t = turn({ sees: () => false });
    t.for(2.1, { darts: [A] });
    expect(t.for(2.1, { darts: [A] }, { kept: true })).toContain("keep");
    // Not of somebody who is there, and not once the darts come out.
    expect(t.for(1.6, () => ({ darts: [A], ...arm() }), { kept: true })).toEqual([]);
    expect(t.for(3.2, {}, { kept: true })).toEqual(["over"]);
  });

  it("takes one picture at most of something printed that the model sees now and then, and ends all the same", () => {
    const print: Dart = { x: 60, y: -190 };
    let n = 0;
    const t = turn({ sees: (d) => d !== print || ++n % 4 === 0, drawn: (d) => d !== print });
    expect(t.for(3.6, { darts: [print] }).filter((s) => s === "take")).toEqual([]);
    expect(t.for(2.1, { darts: [print, A] })).toEqual(["take", "again"]);
    expect(t.for(3.5, { darts: [print, A] })).toEqual([]);
    t.for(1, arm);
    expect(last(t.for(3.2, { darts: [print] }))).toBe("over");
  });

  it("waits while the board isn't in view", () => {
    const t = turn();
    expect(t.for(2.1, { darts: [A] }, { boardFound: false })).toEqual([]);
    expect(t.for(1.6, { darts: [A] })).toEqual(["take", "again"]);
  });
});
