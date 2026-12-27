import { expect, it } from "vitest";
import type { DetectorEvent } from "@knurl/protocol/detector";
import { cameraViews, pictureGame, placeSeen, type Now } from "./cameraView";

it("counts what the camera saw in the turn of the picture, with the darts that are in it now", () => {
  const at = (game: string, turn: number, darts: number, seq: number) => ({ expect: { game, turn, darts }, seq });
  const picture = at("g", 3, 1, 7);
  // The first dart of this picture has been sent, and someone changed a dart in the meantime.
  expect(placeSeen(picture, at("g", 3, 2, 8))).toEqual(at("g", 3, 2, 7));
  // The next player, or a new game: it still belongs to the old one, and the server refuses it.
  expect(placeSeen(picture, at("g", 4, 0, 8))).toEqual(picture);
  expect(placeSeen(picture, at("h", 3, 1, 8))).toEqual(picture);
  let now: typeof picture | null = picture;
  const game = pictureGame(() => now);
  game.taken();
  expect([game.place(), game.isSame()]).toEqual([picture, true]);
  now = at("g", 4, 0, 8);
  expect([game.place(), game.isSame()]).toEqual([picture, false]);
  now = null;
  expect([game.place(), game.isSame()]).toEqual([null, false]);
  // There was no game yet, or there is none any more.
  expect([placeSeen(null, picture), placeSeen(picture, null)]).toEqual([null, null]);
});

it("counts a camera's visits by its takeouts, and starts afresh when the detector does", () => {
  let n = 0;
  const views = cameraViews(() => `id${n++}`);
  const view = (e: DetectorEvent, now: Now | null = { game: "g", turn: 0, seq: 7 }) => views.of(e, now);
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

it("starts a new visit without a takeout when a person had ended the one before", () => {
  const views = cameraViews(() => "id");
  const dart = { type: "dart", dart: { segment: "T20" } } as const;
  const now = { game: "g", turn: 0, seq: 1 };
  views.emptyBoard();
  views.of(dart, now);
  expect(views.of(dart, now)).toMatchObject({ visit: 1, dart: 2 });
  expect(views.of({ ...dart, newVisit: true }, now)).toMatchObject({ visit: 2, dart: 1 });
  expect(views.of(dart, now)).toMatchObject({ visit: 2, dart: 2 });
  expect(views.of({ type: "takeout" }, now)).toMatchObject({ visit: 2 });
  expect(views.of(dart, now)).toMatchObject({ visit: 3, dart: 1 });
});

it("says of a takeout when its darts are of an earlier turn", () => {
  const views = cameraViews(() => "id");
  const dart = { type: "dart", dart: { segment: "T20" } } as const;
  const at = (turn: number, game = "g") => ({ game, turn, seq: 1 });
  const over = (turn: number, e: { over?: true } = {}, game?: string) =>
    views.of({ type: "takeout", ...e }, at(turn, game)).over;
  views.of(dart, at(3));
  expect(over(3)).toBeUndefined();
  // Whatever was counted, the detector knows that a person had ended it.
  expect(over(3, { over: true })).toBe(true);
  // Somebody pressed Next, but this phone didn't hear who.
  views.of(dart, at(3));
  expect(over(4)).toBe(true);
  // Only the last visit matters, and the last dart of it.
  expect(over(5)).toBeUndefined();
  views.of(dart, at(5));
  views.of(dart, at(6));
  expect(over(6)).toBeUndefined();
  // The turn went away again: the darts are those of the one that is back.
  views.of(dart, at(7));
  expect(over(6)).toBeUndefined();
  views.of(dart, at(7));
  views.of({ type: "status", status: "starting" }, at(8));
  expect(over(8)).toBeUndefined();
  views.of(dart, at(7));
  expect(over(8, {}, "g2")).toBeUndefined();
  expect(views.of({ type: "takeout" }, null)).not.toHaveProperty("over");
});

it("numbers only the darts of the game, not the practice darts before it", () => {
  const views = cameraViews(() => "id");
  const dart = { type: "dart", dart: { segment: "T20" } } as const;
  expect(views.of(dart, null)).toEqual({ id: "id", visit: 0 });
  // Those darts are still in the board, so this isn't an empty one.
  views.emptyBoard();
  expect(views.of(dart, { game: "g1", turn: 0, seq: 3 })).toEqual({ id: "id", visit: 0, dart: 1, seq: 3 });
  expect(views.of(dart, { game: "g1", turn: 0, seq: 4 })).toMatchObject({ dart: 2 });
  expect(views.of(dart, { game: "g2", turn: 0, seq: 5 })).toMatchObject({ visit: 0, dart: 1 });
});
