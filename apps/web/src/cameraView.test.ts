import { expect, it } from "vitest";
import type { DetectorEvent } from "@knurl/protocol/detector";
import { cameraViews, type Now } from "./cameraView";

it("counts a camera's visits by its takeouts, and starts afresh when the detector does", () => {
  let n = 0;
  const views = cameraViews(() => `id${n++}`);
  const view = (e: DetectorEvent, now: Now | null = { game: "g", seq: 7 }) => views.of(e, now);
  const dart = { type: "dart", dart: { segment: "T20" } } as const;
  view({ type: "status", status: "starting" });
  const first = view(dart);
  expect(first).toEqual({ id: views.id(), visit: 0, dart: 1, seq: 7 });
  // Losing the board for a moment is still the same run.
  view({ type: "status", status: "no-board" });
  view({ type: "status", status: "ready" });
  expect(view(dart)).toEqual({ id: first.id, visit: 0, dart: 2, seq: 7 });
  // The takeout belongs to the visit it ends.
  expect(view({ type: "takeout" })).toEqual({ id: first.id, visit: 0, seq: 7 });
  expect(view(dart)).toEqual({ id: first.id, visit: 1, dart: 1, seq: 7 });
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

it("numbers only the darts of the game, not the practice darts before it", () => {
  const views = cameraViews(() => "id");
  const dart = { type: "dart", dart: { segment: "T20" } } as const;
  expect(views.of(dart, null)).toEqual({ id: "id", visit: 0 });
  // Those darts are still in the board, so this isn't an empty one.
  views.emptyBoard();
  expect(views.of(dart, { game: "g1", seq: 3 })).toEqual({ id: "id", visit: 0, dart: 1, seq: 3 });
  expect(views.of(dart, { game: "g1", seq: 4 })).toMatchObject({ dart: 2 });
  expect(views.of(dart, { game: "g2", seq: 5 })).toMatchObject({ visit: 0, dart: 1 });
});
