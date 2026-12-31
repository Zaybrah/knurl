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

/** What the others in the room have to know at once. */
export interface Urgent {
  doubtsDartsOut: boolean;
  leavesTurn: number | null;
  missesDart: number | null;
  pictures: boolean;
}

/**
 * Whether the room has to hear `now` at once. Another camera's takeout may be waiting for this one, and someone may be
 * about to throw. And until everyone knows of the pictures, none are made.
 */
export const isUrgent = (now: Urgent, told: Urgent): boolean =>
  (now.doubtsDartsOut && !told.doubtsDartsOut) ||
  (now.leavesTurn !== null && now.leavesTurn !== told.leavesTurn) ||
  (now.missesDart !== null && now.missesDart !== told.missesDart) ||
  (now.pictures && !told.pictures);

/**
 * Tells the room whether this phone's camera model can see the board, so the others know whether to wait for it.
 * `active`: whether it uses the model, null while that isn't known yet: a phone that only taps says so, because the
 * others needn't count on it. `lastFrame` is when the model last looked at a frame, `viewId` which camera this is (see cameraView.ts). `pictures`: it saves
 * training pictures, which the TV shows. `doubtsDartsOut`: it doesn't know whether the darts are out, `asksDartsOut`: and
 * that has been so for a few seconds. The question is about the visit in which it began, so it goes with the last state
 * from then. `video`: someone turned on "Show on the TV" here. `doubtsTwenty`: it isn't sure which number is the 20, so
 * nothing counts. `leavesTurn`: the turn in which it counts nothing, because it couldn't for a while. `missesDart`: the turn
 * in which it left out a dart. `asksEmpty`: it keeps seeing something in the board that should be out, and asks about it. This page always measures while people throw for the bull.
 */
export function useCameraStatus(
  room: Pick<RoomConnection, "status" | "send" | "ahead">,
  active: boolean | null,
  detector: DetectorStatus,
  viewId: () => string,
  lastFrame: () => number,
  pictures: boolean,
  doubtsDartsOut: boolean,
  asksDartsOut: boolean,
  video: boolean,
  doubtsTwenty: boolean,
  leavesTurn: number | null,
  missesDart: number | null,
  asksEmpty: boolean,
): void {
  const { status, send, ahead } = room;
  const toldAt = useRef(-Infinity);
  const told = useRef<Urgent>({ doubtsDartsOut: false, leavesTurn: null, missesDart: null, pictures: false });
  const askedAt = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!asksDartsOut) askedAt.current = undefined;
    else askedAt.current ??= ahead()?.seq;
    if (status !== "open") return;
    if (active === null) return;
    if (!active) return send({ type: "camera.status", status: "off" }, true);
    const urgent = { doubtsDartsOut, leavesTurn, missesDart, pictures };
    const tell = () => {
      toldAt.current = performance.now();
      told.current = urgent;
      const seen = cameraStatus(detector, Date.now() - lastFrame());
      const more = {
        ...(pictures && { pictures }),
        ...(doubtsDartsOut && { doubtsDartsOut }),
        ...(asksDartsOut && { asksDartsOut, seq: askedAt.current }),
        ...(video && { video }),
        ...(doubtsTwenty && { doubtsTwenty }),
        ...(leavesTurn !== null && { leavesTurn }),
        ...(missesDart !== null && { missesDart }),
        ...(asksEmpty && { asksEmpty }),
      };
      send({ type: "camera.status", status: seen, view: viewId(), measuresBull: true, ...more }, true);
      timer = setTimeout(tell, REPEAT_MS);
    };
    const wait = isUrgent(urgent, told.current) ? 0 : toldAt.current + CHANGE_MS - performance.now();
    let timer = setTimeout(tell, Math.max(0, wait));
    return () => clearTimeout(timer);
  }, [
    status,
    send,
    ahead,
    active,
    detector,
    viewId,
    lastFrame,
    pictures,
    doubtsDartsOut,
    asksDartsOut,
    video,
    doubtsTwenty,
    leavesTurn,
    missesDart,
    asksEmpty,
  ]);
}
