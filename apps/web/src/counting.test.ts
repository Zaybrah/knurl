import { expect, it } from "vitest";
import { countingText } from "./counting";

const says = (o: Partial<Parameters<typeof countingText>[0]> = {}) =>
  countingText({ status: "ready", waiting: false, settling: false, ...o });
const STARTING = { status: "Starting", line: "Darts don't count yet.", unsure: true };

it("says whether darts count, and what to do when they don't", () => {
  expect(says()).toEqual({ status: "Counting darts" });
  expect(says({ status: "starting" })).toEqual(STARTING);
  expect(says({ waiting: true })).toEqual({
    status: "Take the darts out",
    line: "Then the camera counts.",
    unsure: true,
  });
  // With an empty board nobody needs to see that question.
  expect(says({ waiting: true, settling: true })).toEqual(STARTING);
});

it("leaves it to the camera's own problem, if it has one", () => {
  for (const status of ["no-board", "paused", "error", "unavailable"] as const)
    expect(says({ status, waiting: true })).toBeNull();
});
