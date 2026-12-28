import { expect, it } from "vitest";
import { secondOpinion } from "./second-opinion";

/** `twenties`: where the second model finds the 20 in the picture as it was, look by look. */
async function opinion(slant: number, twenties: (number | null)[], sure: number[] = [0.9, 0.9, 0.9, 0.5, 0.5, 0.5]) {
  const turns: number[] = [];
  const check = await secondOpinion(slant, (turn) => {
    const i = turns.push(turn) - 1;
    const twenty = twenties[i]!;
    return Promise.resolve(twenty === null ? null : { slant: twenty + turn, sure: sure[i]! });
  });
  return { ...check, turns };
}
/** Upside down it goes for wires near the top. */
const DOWN = [-144, 180, 140];

it("agrees when the second model finds the same 20, also turned, and gets lost upside down", async () => {
  const c = await opinion(4, [4, 3, 6, ...DOWN]);
  expect(c.turns).toEqual([-39, -4, 31, 141, 176, 211]);
  expect(c).toMatchObject({ slant: 4, agrees: true, sure: [0.9, 0.9, 0.9, 0.5, 0.5, 0.5] });
  expect(c.why).toBeUndefined();
  [4, 3, 6, -144, -180, 140].forEach((twenty, i) => expect(c.turned[i]).toBeCloseTo(twenty, 6));
});

it.each([12.1, -12.1, 90, 180])("doesn't look at a board that hangs %d degrees slanted", async (slant) => {
  expect(await opinion(slant, [])).toMatchObject({ agrees: false, why: "slanted", turned: [], turns: [] });
});
it("looks at one that hangs 12 degrees slanted", async () => {
  for (const slant of [12, -12]) expect((await opinion(slant, [slant, slant, slant, ...DOWN])).agrees).toBe(true);
});

it.each([
  ["another number", 40],
  ["the number beside it", -14],
  ["one that is just too far off", 10.1],
  ["no board", null],
])("doesn't agree when it finds %s in any of the first three, and stops there", async (_, twenty) => {
  for (const at of [0, 1, 2]) {
    const all: (number | null)[] = [4, 4, 4, ...DOWN];
    all[at] = twenty;
    const c = await opinion(4, all);
    expect([c.agrees, c.why, c.turns.length]).toEqual([false, "another", at + 1]);
  }
  expect((await opinion(4, [10, -2, 4, ...DOWN])).agrees).toBe(true);
});

it("doesn't agree when it finds one and the same 20 upside down: then the picture was that way", async () => {
  expect(await opinion(0, [0, 0, 0, 176, 180, -178])).toMatchObject({ agrees: false, why: "steady" });
  // Any other number counts as well, as long as it is one.
  expect(await opinion(0, [0, 0, 0, 72, 75, 70])).toMatchObject({ why: "steady" });
  expect((await opinion(0, [0, 0, 0, 72, 79, 75])).agrees).toBe(true);
  expect((await opinion(0, [0, 0, 0, 176, null, -178])).agrees).toBe(true);
});

it("doesn't agree when it is surer upside down, by its least sure look each way", async () => {
  const at = (sure: number[], down: (number | null)[] = DOWN) => opinion(0, [0, 0, 0, ...down], sure);
  expect(await at([0.9, 0.6, 0.9, 0.7, 0.61, 0.8])).toMatchObject({ agrees: false, why: "surer" });
  expect((await at([0.9, 0.6, 0.9, 0.7, 0.6, 0.8])).agrees).toBe(true);
  // Only of the looks that found a board.
  expect((await at([0.9, 0.6, 0.9, 0.1, 0.7, 0.7], [null, 180, 140])).why).toBe("surer");
  expect((await at([0.9, 0.6, 0.9, 0.9, 0.9, 0.9], [null, null, null])).agrees).toBe(true);
});
