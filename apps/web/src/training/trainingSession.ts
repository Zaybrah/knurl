import { reportError } from "../errors";
import { TrainingCamera } from "./camera";
import { Outbox, storedShelf } from "./outbox";
import { saveDeletes, savedKey } from "./phone";

export interface TrainingSession {
  camera: TrainingCamera;
  outbox: Outbox;
}

/** What makes and sends training pictures. Loaded only on a phone that does: see useTraining. */
export function trainingSession(room: string): TrainingSession {
  const outbox = new Outbox({
    shelf: storedShelf(),
    key: () => savedKey()?.key ?? null,
    deletes: savedKey()?.deletes ?? 0,
    onDeletes: saveDeletes,
  });
  return { outbox, camera: new TrainingCamera(room, outbox, reportError) };
}
