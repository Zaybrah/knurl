import type { CameraStatus } from "@knurl/protocol";
import type { DetectorStatus } from "@knurl/protocol/detector";
import { useEffect, useRef } from "react";
import type { RoomConnection } from "./useRoom";

/** The server takes a camera that is silent for 8 seconds for one that isn't watching. */
const REPEAT_MS = 3000;
/** Without a new frame for this long the camera sees nothing, whatever the detector last said. */
const NO_FRAME_MS = 5000;
/** A board that comes and goes doesn't need a message each time. */
const CHANGE_MS = 1000;

export function cameraStatus(detector: DetectorStatus, msSinceFrame: number): CameraStatus {
  // For the room it's the same whether the board or the picture is missing.
  if (detector === "paused") return "no-board";
  if (detector !== "ready") return detector;
  return msSinceFrame > NO_FRAME_MS ? "no-board" : "watching";
}

/**
 * Tells the room whether this phone's camera model can see the board, so the others know whether to wait for it.
 * `active`: whether it uses the model, null while that isn't known yet: a phone that only taps says so, because the
 * others needn't count on it. `lastFrame` is when the model last looked at a frame, `viewId` which camera this is (see cameraView.ts). `pictures`: it saves
 * training pictures, which the TV shows. `asksDartsOut`: it doesn't know whether the darts are out. That is about the visit
 * in which it began, so it goes with the last state from then.
 */
export function useCameraStatus(
  room: Pick<RoomConnection, "status" | "send" | "ahead">,
  active: boolean | null,
  detector: DetectorStatus,
  viewId: () => string,
  lastFrame: () => number,
  pictures: boolean,
  asksDartsOut: boolean,
): void {
  const { status, send, ahead } = room;
  const toldAt = useRef(-Infinity);
  const askedAt = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!asksDartsOut) askedAt.current = undefined;
    else askedAt.current ??= ahead()?.seq;
    if (status !== "open") return;
    if (active === null) return;
    if (!active) return send({ type: "camera.status", status: "off" }, true);
    const tell = () => {
      toldAt.current = performance.now();
      const seen = cameraStatus(detector, Date.now() - lastFrame());
      const more = { ...(pictures && { pictures }), ...(asksDartsOut && { asksDartsOut, seq: askedAt.current }) };
      send({ type: "camera.status", status: seen, view: viewId(), ...more }, true);
      timer = setTimeout(tell, REPEAT_MS);
    };
    let timer = setTimeout(tell, Math.max(0, toldAt.current + CHANGE_MS - performance.now()));
    return () => clearTimeout(timer);
  }, [status, send, ahead, active, detector, viewId, lastFrame, pictures, asksDartsOut]);
}
