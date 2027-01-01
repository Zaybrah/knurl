import { NAMES_PHONE, type BoardPhone } from "@knurl/protocol/board-session";
import { aboutDevice } from "../aboutPhone";
import { logAbout } from "../logAbout";
import { reportError } from "../errors";
import { TrainingCamera } from "./camera";
import { GameLog } from "./gameLog";
import { Outbox, storedShelf } from "./outbox";
import { saveDeletes, savedKey, type TrainingKey } from "./phone";

export interface TrainingSession {
  camera: TrainingCamera;
  log: GameLog;
  outbox: Outbox;
}

/**
 * What kind of phone it is, for the camera that is on. Nothing is even asked after a yes to a text that didn't name it. The
 * owner turned his own phones on himself.
 */
export function deviceOf(
  mine: Pick<TrainingKey, "link" | "visitor" | "told"> | null,
  video: () => HTMLVideoElement | null,
  ask: typeof aboutDevice = aboutDevice,
): () => BoardPhone | null {
  const isOwn = mine !== null && !mine.link && !mine.visitor;
  if (!isOwn && (mine?.told?.text ?? 0) < NAMES_PHONE) return () => null;
  let of: unknown = null;
  let found: BoardPhone | null = null;
  return () => {
    const v = video();
    const camera = v?.videoWidth ? v.srcObject : null;
    if (v && camera && camera !== of) {
      [of, found] = [camera, null];
      void ask(v).then(
        (device) => camera === of && (found = device),
        () => undefined,
      );
    }
    return found;
  };
}

/**
 * What makes and sends training pictures and the camera log. Loaded only on a phone that does: see useTraining.
 * `logging`: whether the log records now. `video`: with the camera that is on.
 */
export function trainingSession(
  room: string,
  logging: (on: boolean) => void,
  video: () => HTMLVideoElement | null,
): TrainingSession {
  const outbox: Outbox = new Outbox({
    shelf: storedShelf(),
    key: () => savedKey()?.key ?? null,
    deletes: savedKey()?.deletes ?? 0,
    told: savedKey()?.told,
    onDeletes: (deletes) => {
      saveDeletes(deletes);
      // Lines from before the delete would go along with the new number, and the server couldn't see that.
      log.discard();
    },
  });
  const log = new GameLog(room, outbox, logAbout, logging, Date.now, deviceOf(savedKey(), video));
  // A visitor's phone only saves the square around the board.
  const whole = savedKey()?.visitor ? () => false : undefined;
  return { outbox, log, camera: new TrainingCamera(room, outbox, reportError, whole) };
}
