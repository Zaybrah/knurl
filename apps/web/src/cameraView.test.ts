import { expect, it } from "vitest";
import { cameraViews } from "./cameraView";

it("counts a camera's visits by its takeouts, and starts afresh when the detector does", () => {
  let n = 0;
  const view = cameraViews(() => `id${n++}`);
  const dart = { type: "dart", dart: { segment: "T20" } } as const;
  view({ type: "status", status: "starting" });
  const first = view(dart);
  expect(first.visit).toBe(0);
  // Losing the board for a moment is still the same run.
  view({ type: "status", status: "no-board" });
  view({ type: "status", status: "ready" });
  expect(view(dart)).toEqual(first);
  // The takeout belongs to the visit it ends.
  expect(view({ type: "takeout" })).toEqual(first);
  expect(view(dart)).toEqual({ id: first.id, visit: 1 });
  view({ type: "status", status: "starting" });
  expect(view(dart)).toEqual({ id: expect.not.stringContaining(first.id) as string, visit: 0 });
});
