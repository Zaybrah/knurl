import { useSyncExternalStore } from "react";
import type { CameraLog } from "../cameraLog";
import { isSaving, type Training, type TrainingState } from "../training/useTraining";

interface Sign {
  text: string;
  bad: boolean;
  testId: string;
}

function picturesSign(s: TrainingState): Sign | null {
  const testId = "saving-pictures";
  if (!s.saving || s.control === "gone") return null;
  if (!isSaving(s)) return { text: "Pictures stopped", bad: true, testId };
  // It goes on by itself, and the top line already says that the connection is gone.
  if (s.paused) return { text: "Pictures paused", bad: false, testId };
  return s.late ? { text: "Saving, not sent", bad: true, testId } : { text: "Saving pictures", bad: false, testId };
}

const never = () => () => undefined;
const nothing = () => null;

/** What this phone keeps while it watches, next to the camera's status: training pictures, a log, or both. */
export function CameraSigns({ log, training }: { log: CameraLog; training: Training | null }) {
  const { recording, quiet, full, problem } = useSyncExternalStore(log.subscribe, log.current);
  const pictures = useSyncExternalStore(training?.subscribe ?? never, training?.current ?? nothing);
  const signs = [
    pictures && picturesSign(pictures),
    // One that goes along by itself has no sign: the pictures are what people in the room have to know about.
    (recording || problem) && !quiet
      ? {
          text: problem ? "Log stopped" : full ? "Recording (full)" : "Recording log",
          bad: problem !== null,
          testId: "log-recording",
        }
      : null,
  ].filter((s): s is Sign => s !== null);
  if (signs.length === 0) return null;
  const line = ({ text, bad, testId }: Sign, className?: string) => (
    <span key={testId} className={className} data-testid={testId}>
      <span className={bad ? "dot dot--bad" : "dot"} aria-hidden="true" />
      {text}
    </span>
  );
  return signs.length === 1 ? line(signs[0]!, "pill") : <div className="camera-signs">{signs.map((s) => line(s))}</div>;
}
