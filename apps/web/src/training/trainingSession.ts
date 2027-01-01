import { logAbout } from "../logAbout";
import { reportError } from "../errors";
import { TrainingCamera } from "./camera";
import { GameLog } from "./gameLog";
import { Outbox, storedShelf } from "./outbox";
import { saveDeletes, savedKey } from "./phone";

export interface TrainingSession {
  camera: TrainingCamera;
  log: GameLog;
  outbox: Outbox;
}

/**
 * What makes and sends training pictures and the camera log. Loaded only on a phone that does: see useTraining.
 * `logging`: whether the log records now.
 */
export function trainingSession(room: string, logging: (on: boolean) => void): TrainingSession {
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
  const log = new GameLog(room, outbox, logAbout, logging);
  // A visitor's phone only saves the square around the board.
  const whole = savedKey()?.visitor ? () => false : undefined;
  return { outbox, log, camera: new TrainingCamera(room, outbox, reportError, whole) };
}
