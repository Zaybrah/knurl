import type { DetectorEvent } from "@knurl/protocol/detector";

/** Which camera saw something, and in which of its visits: see "Several cameras" in docs/protocol.md. */
export interface CameraView {
  id: string;
  visit: number;
  /** For a dart: which one of the visit it is, 1 for the first. */
  dart?: number;
}

/**
 * Keeps a detector's `view` from its events. A detector that starts sees the darts already in the board as
 * new, so it gets a new id then; a lost connection doesn't change it. In visit 0 the darts may be from before
 * it started, so an empty board before the first dart makes it visit 1.
 */
export function cameraViews(newId: () => string) {
  let view = { id: newId(), visit: 0 };
  let darts = 0;
  return {
    /** The view an event belongs to. Call it for every event. */
    of: (e: DetectorEvent): CameraView => {
      if (e.type === "status" && e.status === "starting") {
        view = { id: newId(), visit: 0 };
        darts = 0;
      }
      if (e.type === "dart") return { ...view, dart: ++darts };
      const now = view;
      if (e.type === "takeout") {
        view = { ...view, visit: view.visit + 1 };
        darts = 0;
      }
      return now;
    },
    /** The camera sees the board, without darts. */
    emptyBoard: () => {
      if (view.visit === 0 && darts === 0) view = { ...view, visit: 1 };
    },
  };
}
