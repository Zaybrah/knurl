import { describe, expect, it } from "vitest";
import { polar } from "@knurl/rules";
import { BOARD, CALIBRATION_MM, type Point } from "./board";
import { phonePlace, SteadyPlace, type PhonePlace } from "./phone-place";

const FRAME = { width: 1080, height: 1920 };

type Three = [number, number, number];
const unit = (v: Three): Three => v.map((n) => n / Math.hypot(...v)) as Three;
const cross = (a: Three, b: Three): Three => [
  ...([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]] as Three),
];

interface How {
  lens?: number;
  aim?: Point;
  roll?: number;
  frame?: typeof FRAME;
}

/** What a phone there sees of the board, aimed at a point of it, and rolled. `lens` as part of the longest side. */
function seenFrom(at: PhonePlace, how: How = {}, points = CALIBRATION_MM): Point[] {
  const { lens = 0.7, aim = { x: 0, y: 0 }, roll = 0, frame = FRAME } = how;
  const ahead = unit([aim.x - at.x, aim.y - at.y, -at.z]);
  const side = unit(cross(ahead, [0, 1, 0]));
  const up = cross(side, ahead);
  const [c, s] = [Math.cos(roll), Math.sin(roll)];
  return points.map((p) => {
    const v: Three = [p.x - at.x, -p.y - at.y, -at.z];
    const [x, y, z] = [side, up, ahead].map((a) => a[0] * v[0] + a[1] * v[1] + a[2] * v[2]) as Three;
    const k = (lens * Math.max(frame.width, frame.height)) / z;
    return { x: frame.width / 2 + (x * c - y * s) * k, y: frame.height / 2 - (x * s + y * c) * k };
  });
}
const apart = (a: PhonePlace, b: PhonePlace) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

describe("where the phone is", () => {
  it.each<[PhonePlace, How]>([
    [{ x: 720, y: 360, z: 940 }, {}],
    [{ x: -700, y: 250, z: 900 }, { roll: 0.3 }],
    [{ x: 300, y: -500, z: 800 }, { aim: { x: 60, y: -40 } }],
    [
      { x: 650, y: 300, z: 1500 },
      { lens: 1.6, frame: { width: 1920, height: 1080 } },
    ],
  ])("is right for %o with %o", (at, how) => {
    expect(apart(phonePlace(seenFrom(at, how), how.frame ?? FRAME)!, at)).toBeLessThan(1);
  });
  it("is in front of the board when it sees it straight", () => {
    const { x, y, z } = phonePlace(seenFrom({ x: 0, y: 0, z: 1200 }), FRAME)!;
    expect(Math.hypot(x, y) / z).toBeLessThan(0.02);
  });
  it("isn't known when a point is on the next wire, or moved by an arm", () => {
    const at = { x: 720, y: 360, z: 940 };
    const next = polar(81 + 18, BOARD.doubleOuter);
    expect(phonePlace(seenFrom(at, {}, [...CALIBRATION_MM.slice(0, 3), next]), FRAME)).toBeNull();
    const [a, b, c, d] = seenFrom(at);
    expect(phonePlace([a!, b!, c!, { x: d!.x - 70, y: d!.y }], FRAME)).toBeNull();
  });
});

describe("the steady place", () => {
  const AT = { x: 720, y: 360, z: 940 };
  const [good, bad] = [seenFrom(AT), seenFrom(AT).map((p, i) => (i === 3 ? { x: p.x - 70, y: p.y } : p))];
  const after = (place: SteadyPlace, points: Point[], looks: number, from = 0) => {
    let last: PhonePlace | null = null;
    for (let i = 0; i < looks; i++) last = place.seen(points, FRAME, from + i * 100);
    return last;
  };

  it("is known after five looks", () => {
    expect(after(new SteadyPlace(), good, 4)).toBeNull();
    expect(apart(after(new SteadyPlace(), good, 5)!, AT)).toBeLessThan(2);
  });
  it("is the same object while the points only tremble, so each change can be written down", () => {
    const place = new SteadyPlace();
    const first = after(place, good, 5)!;
    const trembles = good.map((p, i) => ({ x: p.x + (i % 2 ? 0.3 : -0.3), y: p.y }));
    expect(after(place, trembles, 10, 500)).toBe(first);
  });
  it("outlives an arm, but not for longer than two seconds", () => {
    const place = new SteadyPlace();
    after(place, good, 5);
    expect(after(place, bad, 19, 500)).not.toBeNull();
    expect(after(place, bad, 5, 2400)).toBeNull();
  });
  it("follows a phone that was moved, and forgets when it is told to", () => {
    const place = new SteadyPlace();
    after(place, good, 5);
    const there = { x: -700, y: 250, z: 900 };
    expect(apart(after(place, seenFrom(there), 5, 500)!, there)).toBeLessThan(2);
    place.forget();
    expect(after(place, good, 1, 1000)).toBeNull();
  });
});
