import { Banner, Button } from "@knurl/ui";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { CameraLog, MAX_LOG_BYTES, storedPieces } from "../cameraLog";
import { logAbout as about } from "../logAbout";
import type { Training, TrainingState } from "../training/useTraining";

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

/** Where the log goes: it stays here, it goes to the server too, or it would when the switch above is on. */
export function whereLogGoes(s: Pick<TrainingState, "known" | "saving" | "logs"> | null): "here" | "along" | "off" {
  return !s?.known || !s.logs ? "here" : s.saving ? "along" : "off";
}
const GOES = {
  here: "The log stays on this phone; save it as a file to share it.",
  along:
    'This phone records its log by itself during games and sends it to this server, because "Save pictures and camera log" is on.',
  off: 'While "Save pictures and camera log" is off, the log stays on this phone; save it as a file to share it.',
};

const never = () => () => undefined;
const nothing = () => null;

/** Starts, stops, saves and deletes the log. `available`: the camera model is on; a log from before can always be saved. */
export function CameraLogPanel({
  log,
  training,
  available,
}: {
  log: CameraLog;
  training: Training | null;
  available: boolean;
}) {
  const { recording, quiet, size, full, problem } = useSyncExternalStore(log.subscribe, log.current);
  const goes = whereLogGoes(useSyncExternalStore(training?.subscribe ?? never, training?.current ?? nothing));
  const byHand = recording && !quiet;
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
          Helps find out why a dart was scored wrong, and improve the camera. It records the darts the camera saw and
          when, where the board was in the picture, how large that picture is and can be, what this phone sent, the
          score and what people changed in it, how fast the camera works on this phone, and whether the browser closed
          this page by itself. No pictures or names. {GOES[goes]}
        </p>
        {(goes !== "along" || byHand) && (
          <p className="muted">{recording ? "Recording. It continues if this page reloads." : "Recording is off."}</p>
        )}
        {full && (
          <p role="status" data-testid="log-full">
            The log is full ({MAX_LOG_BYTES / 1e6} MB).{" "}
            {recording
              ? "Recording continues, but new parts replace the oldest ones. Save it now to keep what's there."
              : "If you record more, new parts replace the oldest ones."}
          </p>
        )}
        {/* The switch above does that, except for one that someone had started before. */}
        {(goes !== "along" || byHand) && (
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
        )}
        {size > 0 && (
          <>
            <Button onClick={() => attempt(save(), "The log could not be saved. Try again.")}>
              Save log as a file ({megabytes(size)})
            </Button>
            {!recording && (
              <Button
                variant="ghost"
                onClick={() => {
                  const stays = goes === "here" ? "" : " What was already sent stays on the server.";
                  if (!window.confirm(`Delete the camera log from this phone?${stays}`)) return;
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
