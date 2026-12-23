import { expect, it } from "vitest";
import { shownStatus } from "./shownStatus";

it("waits before it says that the board is out of view, longer during a game", () => {
  expect(shownStatus("no-board", "ready", 0, true)).toBe("ready");
  expect(shownStatus("no-board", "ready", 1000, true)).toBe("ready");
  expect(shownStatus("no-board", "ready", 5000, true)).toBe("no-board");
  expect(shownStatus("no-board", "ready", 0, false)).toBe("ready");
  expect(shownStatus("no-board", "ready", 1000, false)).toBe("no-board");
  expect(shownStatus("no-board", "starting", 0, false)).toBe("starting");
});

it("shows everything else at once", () => {
  for (const status of ["starting", "ready", "paused", "error"] as const)
    expect(shownStatus(status, "no-board", 0, true)).toBe(status);
  // The picture moves again, so it isn't paused any more, but there is no board in it.
  expect(shownStatus("no-board", "paused", 0, true)).toBe("no-board");
  expect(shownStatus("no-board", "error", 0, true)).toBe("no-board");
});
