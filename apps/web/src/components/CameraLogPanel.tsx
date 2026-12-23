import { Button } from "@knurl/ui";
import manifest from "@knurl/detector-onnx/model.json";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { CameraLog, MAX_LOG_BYTES, storedPieces } from "../cameraLog";

/** In the tab's own storage: recording goes on after a reload (an update reloads the page), and a new tab starts without. */
const RECORDING_KEY = "knurl.cameraLog";

function remember(recording: boolean): void {
  try {
    if (recording) sessionStorage.setItem(RECORDING_KEY, "on");
    else sessionStorage.removeItem(RECORDING_KEY);
  } catch {
    // Storage blocked: a reload stops the recording.
  }
}

function wasRecording(): boolean {
  try {
    return sessionStorage.getItem(RECORDING_KEY) === "on";
  } catch {
    return false;
  }
}

const about = () => ({ version: __KNURL_VERSION__, model: manifest.file });

/** This phone's camera log, which goes on where it was after a reload. */
export function useCameraLog(): CameraLog {
  const log = useMemo(() => new CameraLog(storedPieces()), []);
  useEffect(() => {
    if (wasRecording()) log.start(about());
    const store = () => void log.store();
    window.addEventListener("pagehide", store);
    document.addEventListener("visibilitychange", store);
    return () => {
      window.removeEventListener("pagehide", store);
      document.removeEventListener("visibilitychange", store);
      store();
    };
  }, [log]);
  return log;
}

/** Says that a log is being recorded, next to the camera's status. */
export function RecordingPill({ log }: { log: CameraLog }) {
  const { recording, full } = useSyncExternalStore(log.subscribe, log.current);
  return recording ? (
    <span className="pill" data-testid="log-recording">
      <span className="dot dot--bad" aria-hidden="true" />
      {full ? "Recording log (full)" : "Recording log"}
    </span>
  ) : null;
}

const megabytes = (bytes: number) => (bytes < 100_000 ? "less than 0.1 MB" : `${(bytes / 1e6).toFixed(1)} MB`);

function saveAs(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // Some browsers only start reading after the click has been handled.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Starts, stops, saves and deletes the log. `available`: the camera model is on; a log from before can always be saved. */
export function CameraLogPanel({ log, available }: { log: CameraLog; available: boolean }) {
  const { recording, size, full, problem } = useSyncExternalStore(log.subscribe, log.current);
  const [failed, setFailed] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  if (!available && !recording && size === 0) return null;
  const attempt = (work: Promise<void>, message: string) => {
    setFailed(null);
    setSaved(null);
    work.catch(() => setFailed(message));
  };
  const save = async () => {
    const file = await log.file();
    const d = new Date();
    const two = (n: number) => String(n).padStart(2, "0");
    const day = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
    const name = `knurl-camera-log-${day}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.jsonl`;
    saveAs(name, file);
    setSaved(name);
  };
  return (
    <details data-testid="camera-log">
      <summary>Camera log</summary>
      <div className="stack camera-log">
        <p className="muted">
          Helps to find out later why a dart was scored wrong. It records where the camera saw darts and when, what this
          phone sent, and the score. No pictures and no names. The log stays on this phone until you save it as a file.
        </p>
        <p className="muted">
          {recording
            ? "Recording is on, also after this page reloads. Press Stop recording to turn it off."
            : "Recording is off."}
        </p>
        <Button
          onClick={() => {
            remember(!recording);
            if (recording) void log.stop();
            else log.start(about());
          }}
        >
          {recording ? "Stop recording" : "Start recording"}
        </Button>
        {size > 0 && (
          <>
            <Button onClick={() => attempt(save(), "The log could not be saved. Try again.")}>
              Save log as a file ({megabytes(size)})
            </Button>
            <Button
              variant="ghost"
              disabled={recording}
              onClick={() => {
                if (window.confirm("Delete the camera log from this phone?"))
                  attempt(log.clear(), "The log could not be deleted. Try again.");
              }}
            >
              Delete log
            </Button>
          </>
        )}
        {full && (
          <p role="status" data-testid="log-full">
            The log has reached its limit of {MAX_LOG_BYTES / 1e6} MB. New parts now replace the oldest ones, so save it
            if you want to keep those.
          </p>
        )}
        {saved && (
          <p role="status" className="camera-log__saved">
            Look for {saved} in your downloads. The log also stays here until you delete it.
          </p>
        )}
        {(problem ?? failed) && <p role="alert">{problem ?? failed}</p>}
      </div>
    </details>
  );
}
