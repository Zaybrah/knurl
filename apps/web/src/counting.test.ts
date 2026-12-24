import { expect, it } from "vitest";
import { countingText } from "./counting";

const says = (o: Partial<Parameters<typeof countingText>[0]> = {}) =>
  countingText({ status: "ready", waiting: false, settling: false, darts: 0, over: false, ...o });
const STARTING = { status: "Starting", line: "Darts don't count yet.", unsure: true };

it("says whether darts count, and what to do when they don't", () => {
  expect(says()).toEqual({ status: "Counting darts" });
  expect(says({ status: "starting" })).toEqual(STARTING);
  const waiting = (darts: number, over = false) => {
    const { status, line, unsure } = says({ waiting: true, darts, over })!;
    expect(unsure).toBe(true);
    return [status, line];
  };
  expect(waiting(0)).toEqual(["Take old darts out", "Tap new ones below."]);
  // Someone who takes them out now loses the rest of the turn.
  for (const darts of [1, 2]) expect(waiting(darts)).toEqual(["Tap this turn", "The camera counts the next one."]);
  // The third dart, or a bust before it.
  for (const said of [waiting(3), waiting(3, true), waiting(1, true)])
    expect(said).toEqual(["Take the darts out", "Then the camera counts."]);
  // With an empty board nobody needs to see that question.
  expect(says({ waiting: true, settling: true })).toEqual(STARTING);
});

it("leaves it to the camera's own problem, if it has one", () => {
  for (const status of ["no-board", "paused", "error", "unavailable"] as const)
    expect(says({ status, waiting: true })).toBeNull();
});
