import { Banner, Button } from "@knurl/ui";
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

/** Says that a log is being recorded, or that recording failed, next to the camera's status. */
export function RecordingPill({ log }: { log: CameraLog }) {
  const { recording, full, problem } = useSyncExternalStore(log.subscribe, log.current);
  if (!recording && !problem) return null;
  return (
    <span className="pill" data-testid="log-recording">
      <span className={problem ? "dot dot--bad" : "dot"} aria-hidden="true" />
      {problem ? "Log stopped" : full ? "Recording (full)" : "Recording log"}
    </span>
  );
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
  if (!available && !recording && !problem && size === 0) return null;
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
    <details className="camera-log" data-testid="camera-log">
      <summary>Camera log</summary>
      <div className="stack">
        <p className="muted">
          Helps find out later why a dart was scored wrong. It records the darts the camera saw and when, what this
          phone sent, and the score. No pictures or names. The log stays on this phone; save it as a file to share it.
        </p>
        <p className="muted">{recording ? "Recording. It continues if this page reloads." : "Recording is off."}</p>
        {full && (
          <p role="status" data-testid="log-full">
            The log is full ({MAX_LOG_BYTES / 1e6} MB).{" "}
            {recording
              ? "Recording continues, but new parts replace the oldest ones. Save it now to keep what's there."
              : "If you record more, new parts replace the oldest ones."}
          </p>
        )}
        <Button
          onClick={() => {
            remember(!recording);
            if (recording) return void log.stop();
            setFailed(null);
            setSaved(null);
            log.start(about());
          }}
        >
          {recording ? "Stop recording" : "Start recording"}
        </Button>
        {size > 0 && (
          <>
            <Button onClick={() => attempt(save(), "The log could not be saved. Try again.")}>
              Save log as a file ({megabytes(size)})
            </Button>
            {!recording && (
              <Button
                variant="ghost"
                onClick={() => {
                  if (!window.confirm("Delete the camera log from this phone?")) return;
                  // Not after a reload either, when recording had stopped by itself.
                  remember(false);
                  attempt(log.clear(), "The log could not be deleted. Try again.");
                }}
              >
                Delete log
              </Button>
            )}
          </>
        )}
        {saved && (
          <p role="status" className="camera-log__saved">
            Look for {saved} in your downloads. The log also stays here until you delete it.
          </p>
        )}
        {(problem ?? failed) && <Banner tone="bad">{problem ?? failed}</Banner>}
      </div>
    </details>
  );
}
