import { expect, it } from "vitest";
import { cameraViews } from "./cameraView";

it("counts a camera's visits by its takeouts, and starts afresh when the detector does", () => {
  let n = 0;
  const views = cameraViews(() => `id${n++}`);
  const view = views.of;
  const dart = { type: "dart", dart: { segment: "T20" } } as const;
  view({ type: "status", status: "starting" });
  const first = view(dart);
  expect(first).toEqual({ id: first.id, visit: 0, dart: 1 });
  // Losing the board for a moment is still the same run.
  view({ type: "status", status: "no-board" });
  view({ type: "status", status: "ready" });
  expect(view(dart)).toEqual({ id: first.id, visit: 0, dart: 2 });
  // The takeout belongs to the visit it ends.
  expect(view({ type: "takeout" })).toEqual({ id: first.id, visit: 0 });
  expect(view(dart)).toEqual({ id: first.id, visit: 1, dart: 1 });
  view({ type: "status", status: "starting" });
  const again = view(dart);
  expect(again).toMatchObject({ visit: 0, dart: 1 });
  expect(again.id).not.toBe(first.id);
  // An empty board matters only before the first dart: later on, the takeout says so.
  views.emptyBoard();
  expect(view(dart)).toMatchObject({ visit: 0, dart: 2 });
  view({ type: "status", status: "starting" });
  views.emptyBoard();
  views.emptyBoard();
  expect(view(dart)).toMatchObject({ visit: 1, dart: 1 });
});
