import type { DetectorEvent } from "@knurl/protocol/detector";
import { expect, it } from "vitest";
import { unaskedDarts } from "./unaskedDarts";

const dart: DetectorEvent = { type: "dart", dart: { segment: "S20" } };
const after = (events: [DetectorEvent, playing?: boolean][]) =>
  events.reduce((n, [e, playing = false]) => unaskedDarts(n, e, playing), 0);

it("counts darts without a game until the board is empty again", () => {
  expect(after([[dart]])).toBe(1);
  expect(after([[dart], [{ type: "status", status: "no-board" }], [{ type: "status", status: "ready" }], [dart]])).toBe(
    2,
  );
  expect(after([[dart], [dart], [{ type: "takeout" }]])).toBe(0);
  // It starts looking from scratch, and will count what is still there again.
  expect(after([[dart], [{ type: "status", status: "starting" }]])).toBe(0);
});

it("leaves out the darts of a game, which are still in the board when it is over", () => {
  expect(
    after([
      [dart, true],
      [dart, true],
    ]),
  ).toBe(0);
  expect(after([[dart, true], [dart]])).toBe(1);
});
