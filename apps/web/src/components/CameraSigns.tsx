import { useSyncExternalStore } from "react";
import type { CameraLog } from "../cameraLog";
import { useAfter } from "../counting";
import { isSaving, isStarting, type Training, type TrainingState } from "../training/useTraining";

interface Sign {
  text: string;
  bad: boolean;
  testId: string;
}

/** Mostly it takes less, and then a sign that comes and goes would only be in the way. */
const STARTING_MS = 1000;

/** `long`: it has been starting for longer than that. */
export function picturesSign(s: TrainingState, long: boolean): Sign | null {
  const testId = "saving-pictures";
  if (!s.saving || s.control === "gone") return null;
  // Nothing is wrong with the phone then, and its user can't do anything about it.
  const isLimit = s.trouble === "no-room" || s.trouble === "enough";
  if (s.visitor && (!s.asks || s.trouble === "removed")) return null;
  if (s.visitor && (s.closedTwice || isLimit)) return { text: "Pictures paused", bad: false, testId };
  if (isStarting(s)) return long ? { text: "Pictures starting", bad: false, testId } : null;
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
  const long = useAfter(pictures && isStarting(pictures) ? "starting" : null, STARTING_MS);
  const signs = [
    pictures && picturesSign(pictures, long),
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
