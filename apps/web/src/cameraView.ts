import type { DetectorEvent } from "@knurl/protocol/detector";

/** Which camera saw something, and in which of its visits: see "Several cameras" in docs/protocol.md. */
export interface CameraView {
  id: string;
  visit: number;
}

/**
 * Keeps a detector's `view` from its events. A detector that starts sees the darts already in the board as
 * new, so it gets a new id then; a lost connection doesn't change it. Returns the view for this event.
 */
export function cameraViews(newId: () => string): (e: DetectorEvent) => CameraView {
  let view = { id: newId(), visit: 0 };
  return (e) => {
    if (e.type === "status" && e.status === "starting") view = { id: newId(), visit: 0 };
    const now = view;
    if (e.type === "takeout") view = { ...view, visit: view.visit + 1 };
    return now;
  };
}
