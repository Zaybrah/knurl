import type { DetectionResult } from "@knurl/detector-onnx";
import { manualDetector, type DetectorEvent } from "@knurl/protocol/detector";
import type { ServerMessage } from "@knurl/protocol";
import { isSegment } from "@knurl/rules";
import { Board, Button, DartSlots } from "@knurl/ui";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { cameraModelDetector, modelInstalled } from "../cameraModel";
import { cameraViews, type CameraView, type Now } from "../cameraView";
import { PhoneBar } from "../components/Bars";
import { CameraLogPanel, useCameraLog } from "../components/CameraLogPanel";
import { CameraSigns } from "../components/CameraSigns";
import { RoomUnavailable } from "../components/RoomUnavailable";
import { TrainingSwitch } from "../components/TrainingSwitch";
import { DrawnBoard, drawingLast } from "../drawnBoard";
import { reportError } from "../errors";
import { currentTurn, slotsFor, visitTotal } from "../format";
import { withPending, type QueuedCommand } from "../pending";
import { isSaving, useInRoom, useScoringFirst, useTraining } from "../training/useTraining";
import { useCameraStatus } from "../useCameraStatus";
import { visitEnds } from "../visitEnds";
import { cameraAllowed, useCameraStream } from "../useCameraStream";
import { useDetector } from "../useDetector";
import { newOp, useRoom, type PendingEntry } from "../useRoom";
import { useWakeLock } from "../useWakeLock";
import { GameResult } from "../components/GameResult";
import { CameraModelPage, STATUS_TEXT } from "./CameraModelPage";

const never = () => () => undefined;

type Source = "manual" | "model";
const SOURCE_KEY = "knurl.cameraSource";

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
  const training = useTraining(code);
  const ends = useMemo(() => visitEnds(), []);
  const observer = useMemo(
    () => ({
      sent: (c: QueuedCommand) => log.sent(c),
      received: (m: ServerMessage) => {
        log.received(m);
        ends.received(m);
        training?.received(m);
      },
    }),
    [log, ends, training],
  );
  const room = useRoom(code, "camera", observer);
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
  useScoringFirst(training, pending.length > 0, game);
  useInRoom(training, room.status === "open");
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
  // Everyone in the room is told, also before the first picture. Without the model there are none.
  const saving = useSyncExternalStore(
    training?.subscribe ?? never,
    () => training !== null && isSaving(training.current()),
  );
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);

  const modelViews = useMemo(() => cameraViews(newOp), []);
  const drawn = useMemo(() => new DrawnBoard(), []);
  const drawingFailed = useCallback(
    (e: unknown) => {
      reportError(e);
      drawn.takeAway();
    },
    [drawn],
  );
  const model = useMemo(
    () =>
      cameraModelDetector(
        modelViews.emptyBoard,
        drawingLast<[DetectionResult, HTMLVideoElement, CanvasImageSource | null]>(
          (result) => log.frame(result, result.frame.width, result.frame.height),
          (result, video) => drawn.seen(result, result.frame, video.clientWidth / result.frame.width),
          drawingFailed,
          (result, _video, frame) =>
            training?.look(result, frame, () => {
              const now = ahead();
              return now && !now.game.finished ? now.expect : null;
            }),
        ),
      ),
    [modelViews, log, drawn, drawingFailed, training, ahead],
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
        if (id === manual.id) ends.clear(now.expect.turn);
      }
    },
    [ahead, queue, manual, ends],
  );
  // Not on Darts out: without it that is a person's choice, not something the camera saw.
  const manualOnEvent = useMemo(
    () => onEvent(manual.id, (e) => (e.type === "dart" ? modelViews.ofTap() : undefined)),
    [onEvent, manual, modelViews],
  );
  const modelOnEvent = useMemo(
    () =>
      drawingLast(
        onEvent(model.id, modelViews.of),
        (e) => {
          ends.event(e);
          drawn.event(e);
        },
        drawingFailed,
        (e) => training?.event(e),
      ),
    [onEvent, model, modelViews, ends, drawn, drawingFailed, training],
  );
  useEffect(() => ends.follow(model, drawn), [ends, model, drawn]);
  // Stopped, or the camera is off: keep no picture. This runs after the detector has let go of its own.
  const looking = useModel && video !== null;
  useEffect(() => (looking ? () => training?.release() : undefined), [looking, training]);
  useDetector(manual, null, manualOnEvent);
  // Without a video it never starts: the model only runs while chosen and the camera is on.
  const modelState = useDetector(model, useModel ? video : null, modelOnEvent);
  useCameraStatus(
    room,
    source === "model" && installed === null ? null : useModel,
    modelState.status,
    modelViews.id,
    model.lastFrameAt,
    saving && useModel,
  );

  if (room.status === "no-room" || room.status === "room-full" || room.status === "outdated")
    return <RoomUnavailable code={code} status={room.status} />;
  const players = game?.log.config.players ?? [];
  const current = game && !game.finished ? currentTurn(game) : undefined;
  const connected = room.status === "open";

  // Not `useModel`: a phone that scores with the model doesn't show the tapping page first while it checks for it.
  const modelPage = source === "model" && installed !== false;
  const sourceChoice = (
    <label className="pill source-choice">
      <span className="k-sr">Scoring source</span>
      <select
        aria-label="Scoring source"
        value={modelPage ? "model" : "manual"}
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
      >
        <option value="manual">{manual.label}</option>
        <option value="model" disabled={installed !== true}>
          {installed === true || modelPage ? "Camera model (experimental)" : "Camera model (not installed yet)"}
        </option>
      </select>
    </label>
  );
  const scoring = game && !game.finished && (
    <>
      <div className="camera-slots">
        <DartSlots
          darts={slotsFor(current, game.kind)}
          total={visitTotal(current)}
          current={game.turnClosed ? undefined : current?.darts.length}
          label="This visit"
        />
      </div>
      <div className="remote-board" aria-disabled={!connected}>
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
  );
  if (modelPage) {
    return (
      <CameraModelPage
        code={code}
        room={room}
        game={game}
        useModel={useModel}
        detector={modelState}
        onVideo={setVideo}
        drawn={drawn}
        log={log}
        training={training}
        source={sourceChoice}
      >
        {scoring}
      </CameraModelPage>
    );
  }

  return (
    <main className="phone">
      <PhoneBar code={code} room={room} context="Camera" />
      <div className="camera-pills">
        <span className="pill">
          <span className="dot dot--ok" aria-hidden="true" />
          <span data-testid="detector-status">{STATUS_TEXT.ready}</span>
        </span>
        {/* No pictures while someone taps: only what the model sees is saved. */}
        <CameraSigns log={log} training={null} />
        {sourceChoice}
      </div>
      {installed === true ? (
        <p className="muted">
          This phone scores by tapping the board. Choose Camera model above to try experimental automatic scoring.
        </p>
      ) : (
        <p className="muted">
          Automatic camera scoring is experimental and its model is not installed on this server. Until then, this phone
          scores by tapping the board.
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
          {scoring}
        </>
      )}
      <CameraView onVideo={setVideo} />
      <TrainingSwitch training={training} tapping />
      <CameraLogPanel log={log} available={false} />
    </main>
  );
}

/** The live camera view while tapping, to find a good spot for the phone. */
function CameraView({ onVideo }: { onVideo: (v: HTMLVideoElement | null) => void }) {
  const [on, setOn] = useState(false);
  const { video, error, clearError } = useCameraStream(on, onVideo, () => setOn(false));

  if (!cameraAllowed()) {
    return (
      <p className="muted" data-testid="camera-insecure">
        The camera needs a secure (HTTPS) connection. See the self-hosting guide for HTTPS options.
      </p>
    );
  }
  return (
    <section className="stack" aria-label="Camera preview">
      <Button
        variant="ghost"
        onClick={() => {
          if (!on) clearError();
          setOn(!on);
        }}
      >
        {on ? "Hide camera view" : "Show camera view"}
      </Button>
      {error && <p role="alert">Camera unavailable: {error}</p>}
      {on && <video ref={video} className="camera-video" playsInline muted data-testid="camera-video" />}
    </section>
  );
}
