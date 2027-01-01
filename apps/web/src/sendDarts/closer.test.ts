import { expect, it } from "vitest";
import { Distance } from "./closer";

/** So many seconds with a board of this size, looked at five times a second. */
function phone() {
  const distance = new Distance();
  let at = 0;
  return {
    distance,
    for(seconds: number, ...rings: number[]) {
      for (const end = at + seconds * 1000; at < end; at += 200) distance.seen(rings[(at / 200) % rings.length]!, at);
      return distance.is;
    },
  };
}

it("knows nothing until the board has been in view for two seconds", () => {
  const p = phone();
  expect([p.for(1.8, 287), p.distance.isKnown]).toEqual([null, false]);
  expect([p.for(0.6, 287), p.distance.isKnown]).toEqual(["half", true]);
  // Out of view, and back: what it said stays on the page, but nobody can begin with it.
  p.distance.lost();
  expect([p.for(1.8, 600), p.distance.isKnown]).toEqual(["half", false]);
  expect([p.for(0.6, 600), p.distance.isKnown]).toEqual(["fine", true]);
  // Also when it's between two sizes all the time.
  const q = phone();
  q.for(3, 498, 502);
  expect(q.distance.isKnown).toBe(true);
});

it("says how much closer by the shortest side of the ring", () => {
  for (const [ring, is] of [
    [334, "half"],
    [335, "third"],
    [399, "third"],
    [400, "bit"],
    [499, "bit"],
    [500, "fine"],
  ] as const)
    expect(phone().for(3, ring)).toBe(is);
});

it("only says something else after a second, and asks after two", () => {
  const p = phone();
  p.for(3, 300);
  expect(p.for(1, 360)).toBe("half");
  expect(p.for(0.4, 360)).toBe("third");
  // Somebody moves it: it trembles around the limit.
  expect(p.for(4, 390, 410)).toBe("third");
  expect(p.for(1.4, 520)).toBe("fine");
  expect(p.for(1.8, 450)).toBe("fine");
  expect(p.for(0.6, 450)).toBe("bit");
});
