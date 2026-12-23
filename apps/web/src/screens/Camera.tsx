import { manualDetector, type DetectorEvent } from "@knurl/protocol/detector";
import { isSegment } from "@knurl/rules";
import { Board, Button, DartSlots } from "@knurl/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cameraModelDetector, modelInstalled } from "../cameraModel";
import { cameraViews, type CameraView, type Now } from "../cameraView";
import { PhoneBar } from "../components/Bars";
import { CameraLogPanel, RecordingPill, useCameraLog } from "../components/CameraLogPanel";
import { RoomUnavailable } from "../components/RoomUnavailable";
import { currentTurn, slotsFor, visitTotal } from "../format";
import { withPending } from "../pending";
import { useCameraStatus } from "../useCameraStatus";
import { useDetector } from "../useDetector";
import { newOp, useRoom, type PendingEntry } from "../useRoom";
import { useWakeLock } from "../useWakeLock";
import { GameResult } from "../components/GameResult";

const STATUS_TEXT = {
  starting: "Starting",
  ready: "Ready",
  "no-board": "Board not in view",
  paused: "Camera paused",
  error: "Detector error",
} as const;

type Source = "manual" | "model";
const SOURCE_KEY = "knurl.cameraSource";

/** When something keeps pausing the video, the page starts it again at most this often. */
const PLAY_EVERY_MS = 1000;

/**
 * Browsers often give 640x480 when no size is asked for. The model looks at a 640 px square with the board's
 * double ring about 483 px across; at 1080p the board has that detail once it fills about 45% of the short
 * side. A larger frame would only be scaled down. "ideal" lets a camera without this size give what it has.
 */
const CAMERA_SIZE = { width: { ideal: 1920 }, height: { ideal: 1080 } };

function savedSource(): Source {
  try {
    return localStorage.getItem(SOURCE_KEY) === "model" ? "model" : "manual";
  } catch {
    return "manual";
  }
}

/**
 * The camera role: detectors report darts and takeouts to the room. Tapping the board always works; the
 * camera model runs alongside it when this server has the model file and the phone chose it.
 */
export function Camera({ code }: { code: string }) {
  const log = useCameraLog();
  const room = useRoom(code, "camera", log);
  const { snapshot, pending, ahead, queue } = room;
  const manual = useMemo(() => manualDetector(), []);
  // The game with this phone's darts still on their way, like the remote shows it. Not what the model
  // has sent: another camera may have reported that dart already, or still see darts after this one's takeout.
  const game = useMemo(() => {
    if (!snapshot) return null;
    const fromModel = ({ command: c }: PendingEntry) =>
      c.type === "throw" ? c.source !== manual.id : c.type === "takeout" && c.view !== undefined;
    const shown = pending.filter((e) => !(e.sent && fromModel(e)));
    return withPending(
      snapshot,
      shown.map((e) => e.command),
    ).game;
  }, [snapshot, pending, manual]);
  useWakeLock(true);
  const [source, setSource] = useState<Source>(savedSource);
  // null while checking whether this server has the model file.
  const [installed, setInstalled] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void modelInstalled().then((ok) => live && setInstalled(ok));
    return () => {
      live = false;
    };
  }, []);
  const useModel = source === "model" && installed === true;
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);

  const modelViews = useMemo(() => cameraViews(newOp), []);
  const model = useMemo(
    () => cameraModelDetector(modelViews.emptyBoard, (...frame) => log.frame(...frame)),
    [modelViews, log],
  );
  // Darts and takeouts go through the queue with the position they were made for, so one that crosses
  // a remote's Next (a late dart, a takeout in flight) is refused by the server instead of landing on
  // the next player's visit or skipping a player.
  const onEvent = useCallback(
    (id: string, viewOf: (e: DetectorEvent, now: Now | null) => CameraView | undefined) => (e: DetectorEvent) => {
      const now = ahead();
      const view = viewOf(e, now && { game: now.expect.game, seq: now.seq });
      if (!now) return;
      if (e.type === "dart") {
        const { segment, x, y, confidence } = e.dart;
        if (!isSegment(segment)) return;
        const dart = {
          segment,
          ...(x !== undefined && y !== undefined && { x, y }),
          ...(confidence !== undefined && { confidence }),
        };
        queue({ type: "throw", dart, source: id, ...(view && { view }) }, now.expect);
      } else if (e.type === "takeout") {
        // The server knows which darts the model saw, so its takeout never ends another player's visit.
        queue({ type: "takeout", ...(view && { view }) }, now.expect);
      }
    },
    [ahead, queue],
  );
  // Not on Darts out: without it that is a person's choice, not something the camera saw.
  const manualOnEvent = useMemo(
    () => onEvent(manual.id, (e) => (e.type === "dart" ? modelViews.ofTap() : undefined)),
    [onEvent, manual, modelViews],
  );
  const modelOnEvent = useMemo(() => onEvent(model.id, modelViews.of), [onEvent, model, modelViews]);
  useDetector(manual, null, manualOnEvent);
  // Without a video it never starts: the model only runs while chosen and the camera is on.
  const modelState = useDetector(model, useModel ? video : null, modelOnEvent);
  useCameraStatus(
    room,
    source === "model" && installed === null ? null : useModel,
    modelState.status,
    modelViews.id,
    model.lastFrameAt,
  );
  const detector = useModel ? modelState : { status: "ready" as const, message: null };

  if (room.status === "no-room" || room.status === "room-full" || room.status === "outdated")
    return <RoomUnavailable code={code} status={room.status} />;
  const players = game?.log.config.players ?? [];
  const current = game && !game.finished ? currentTurn(game) : undefined;
  const connected = room.status === "open";

  return (
    <main className="phone">
      <PhoneBar code={code} room={room} context="Camera" />
      <div className="camera-pills">
        <span className="pill">
          <span
            className={`dot${detector.status === "ready" ? " dot--ok" : detector.status === "error" ? " dot--bad" : ""}`}
            aria-hidden="true"
          />
          <span data-testid="detector-status">{STATUS_TEXT[detector.status]}</span>
        </span>
        <label className="pill">
          <span className="k-sr">Scoring source</span>
          <select
            aria-label="Scoring source"
            value={useModel ? "model" : "manual"}
            onChange={(e) => {
              const next = e.target.value === "model" ? "model" : "manual";
              setSource(next);
              try {
                localStorage.setItem(SOURCE_KEY, next);
              } catch {
                // Private mode: the choice lasts until the page is closed.
              }
            }}
            className="input"
            style={{ minHeight: 32, border: 0, padding: 0, background: "transparent" }}
          >
            <option value="manual">{manual.label}</option>
            <option value="model" disabled={installed !== true}>
              {installed === true ? "Camera model (experimental)" : "Camera model (not installed yet)"}
            </option>
          </select>
        </label>
        <RecordingPill log={log} />
      </div>
      {useModel ? (
        <p className="muted">
          Camera scoring is experimental and makes mistakes: check each dart, and tap the board to add one it missed.
          Correct a wrong one from a remote.
        </p>
      ) : installed === true ? (
        <p className="muted">
          This phone scores by tapping the board. Choose Camera model above to try experimental automatic scoring.
        </p>
      ) : (
        <p className="muted">
          Automatic camera scoring is experimental and its model is not installed on this server. Until then, this phone
          scores by tapping the board.
        </p>
      )}
      {useModel && detector.message && (
        <p className="muted" data-testid="detector-message" role={detector.status === "error" ? "alert" : undefined}>
          {detector.message}
        </p>
      )}
      {!game ? (
        <p className="muted">Waiting for a game to start on the scoreboard or a remote…</p>
      ) : game.finished ? (
        <GameResult game={game} as="h2" className="phone-title" />
      ) : (
        <>
          <h2 className="remote-name" data-testid="camera-player">
            {players[game.currentPlayer]} to throw
          </h2>
          <DartSlots
            darts={slotsFor(current, game.kind)}
            total={visitTotal(current)}
            current={game.turnClosed ? undefined : current?.darts.length}
            label="This visit"
          />
          <div className="remote-board">
            <Board
              onSelect={connected ? (s) => manual.tap({ segment: s.segment, x: s.x, y: s.y }) : undefined}
              hit={current?.darts.at(-1) ? [current.darts.at(-1)!.segment] : []}
              label="Dartboard. Tap where the dart landed."
            />
          </div>
          <div className="remote-actions" style={{ gridTemplateColumns: "1fr 1.6fr" }}>
            <Button onClick={() => manual.tap({ segment: "MISS" })} disabled={!connected}>
              Miss
            </Button>
            <Button
              variant={game.turnClosed ? "primary" : "secondary"}
              onClick={() => manual.takeout()}
              disabled={!connected}
            >
              Darts out
            </Button>
          </div>
        </>
      )}
      <CameraView required={useModel} onVideo={setVideo} />
      <CameraLogPanel log={log} available={useModel} />
    </main>
  );
}

/**
 * The live camera view. Optional while tapping, to find a good spot for the phone; always on while the
 * camera model scores, which reads its frames.
 */
function CameraView({ required, onVideo }: { required: boolean; onVideo: (v: HTMLVideoElement | null) => void }) {
  const [wanted, setWanted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const on = required || wanted;

  useEffect(() => {
    if (!on) return;
    let stream: MediaStream | null = null;
    let cancelled = false;
    // Not the autoplay attribute: browsers pause such a video when it is scrolled out of view, and the model would
    // look at a frozen picture. It is only for a browser that doesn't allow play() without a tap.
    const v = video.current;
    let nextPlay = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const play = () => {
      clearTimeout(retry);
      if (cancelled || !v?.srcObject || document.visibilityState !== "visible") return;
      const wait = nextPlay - performance.now();
      if (wait > 0) return void (retry = setTimeout(() => v.paused && play(), wait));
      nextPlay = performance.now() + PLAY_EVERY_MS;
      v.play().catch((e: unknown) => {
        if (e instanceof DOMException && e.name === "NotAllowedError") v.autoplay = true;
      });
    };
    v?.addEventListener("pause", play);
    document.addEventListener("visibilitychange", play);
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment", ...CAMERA_SIZE }, audio: false })
      .then((s) => {
        if (cancelled) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        if (video.current) {
          video.current.srcObject = s;
          play();
          onVideo(video.current);
        }
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
        setWanted(false);
      });
    return () => {
      cancelled = true;
      clearTimeout(retry);
      v?.removeEventListener("pause", play);
      document.removeEventListener("visibilitychange", play);
      onVideo(null);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [on, onVideo]);

  if (!window.isSecureContext || !navigator.mediaDevices) {
    return (
      <p className="muted" data-testid="camera-insecure">
        The camera needs a secure (HTTPS) connection. See the self-hosting guide for HTTPS options.
      </p>
    );
  }
  return (
    <section className="stack" aria-label="Camera preview">
      {!required && (
        <Button
          variant="ghost"
          onClick={() => {
            if (!on) setError(null);
            setWanted(!wanted);
          }}
        >
          {on ? "Hide camera view" : "Show camera view"}
        </Button>
      )}
      {error && <p role="alert">Camera unavailable: {error}</p>}
      {on && <video ref={video} className="camera-video" playsInline muted data-testid="camera-video" />}
    </section>
  );
}
