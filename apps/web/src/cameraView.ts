import type { DetectorEvent } from "@knurl/protocol/detector";

/** Which camera saw something, and in which of its visits: see "Several cameras" in docs/protocol.md. */
export interface CameraView {
  id: string;
  visit: number;
  /** For a dart: which one of the visit it is in this game, 1 for the first. */
  dart?: number;
  /** The last state this phone had received when it saw this. */
  seq?: number;
  /** For a takeout: these are the darts of an earlier turn, so it only ends the turn that is on when that is complete. */
  over?: true;
}

/** The game and turn an event is for, and the last state received. */
export interface Now {
  game: string;
  turn: number;
  seq: number;
}

/**
 * Where something counts that the camera saw: in the turn of the picture, also when the game went on while the model
 * looked at it. The server then refuses it. How many darts the turn has is as it is now: two can come from one picture.
 */
export function placeSeen<T extends { expect: { game: string; turn: number }; seq: number }>(
  picture: T | null,
  now: T | null,
): T | null {
  if (!picture || !now) return null;
  const same = picture.expect.game === now.expect.game && picture.expect.turn === now.expect.turn;
  return same ? { ...now, seq: picture.seq } : picture;
}

/** The game at the moment of the picture that the model looks at. `ahead`: how it is now. */
export function pictureGame<T extends { expect: { game: string; turn: number }; seq: number }>(ahead: () => T | null) {
  let picture: T | null = null;
  return {
    taken: () => void (picture = ahead()),
    /** For what the model saw in it. */
    place: () => placeSeen(picture, ahead()),
    /** Whether nothing was thrown or changed since. */
    isSame: () => JSON.stringify(picture?.expect) === JSON.stringify(ahead()?.expect),
  };
}

/**
 * Keeps a detector's `view` from its events. A detector that starts sees the darts already in the board as
 * new, so it gets a new id then; a lost connection doesn't change it. In visit 0 the darts may be from before
 * it started, so an empty board before the first dart makes it visit 1. Only darts seen during the game get a
 * number: practice darts are never sent, so the server would think it had lost them.
 */
export function cameraViews(newId: () => string) {
  let view = { id: newId(), visit: 0 };
  let sawDarts = false;
  let darts = 0;
  let game: string | undefined;
  /** The turn of the last dart of this visit. */
  let turn: number | null = null;
  return {
    /** The view an event belongs to. Call it for every event, also without a game (`now` null). */
    of: (e: DetectorEvent, now: Now | null): CameraView => {
      const seq = now ? { seq: now.seq } : {};
      if (now && now.game !== game) {
        game = now.game;
        darts = 0;
        turn = null;
      }
      if (e.type === "status" && e.status === "starting") {
        view = { id: newId(), visit: 0 };
        sawDarts = false;
        darts = 0;
        turn = null;
      }
      if (e.type === "dart") {
        // A person ended the visit before, so there was no takeout.
        if (e.newVisit) {
          view = { ...view, visit: view.visit + 1 };
          darts = 0;
        }
        sawDarts = true;
        turn = now && now.turn;
        return { ...view, ...(now && { dart: ++darts }), ...seq };
      }
      let current: CameraView = { ...view, ...seq };
      if (e.type === "takeout") {
        // Somebody pressed Next while this phone had no connection: then the detector doesn't know that it was over.
        if (e.over || (now && turn !== null && turn < now.turn)) current = { ...current, over: true };
        turn = null;
        view = { ...view, visit: view.visit + 1 };
        sawDarts = false;
        darts = 0;
      }
      return current;
    },
    /** For a dart tapped on this phone: which camera it is. */
    ofTap: (): CameraView => view,
    /** Its darts are of this turn, also when it saw them before that began. */
    goesOn: (to: number) => void (turn = to),
    id: () => view.id,
    /** The camera sees the board, without darts. */
    emptyBoard: () => {
      if (view.visit === 0 && !sawDarts) view = { ...view, visit: 1 };
    },
  };
}
