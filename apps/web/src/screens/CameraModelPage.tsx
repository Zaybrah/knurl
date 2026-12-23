import type { DetectorStatus } from "@knurl/protocol/detector";
import type { GameState } from "@knurl/rules";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import type { CameraLog } from "../cameraLog";
import { framePlace, type FrameSize } from "../cameraPicture";
import { PhoneBar } from "../components/Bars";
import { BoardLines } from "../components/BoardLines";
import { CameraLogPanel } from "../components/CameraLogPanel";
import { CameraSigns } from "../components/CameraSigns";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { GameResult } from "../components/GameResult";
import { PlayerScore } from "../components/PlayerScore";
import { TrainingSwitch } from "../components/TrainingSwitch";
import type { DrawnBoard } from "../drawnBoard";
import { useShownStatus, type ShownStatus } from "../shownStatus";
import type { SpotHint } from "../spotHints";
import type { Training } from "../training/useTraining";
import { cameraAllowed, useCameraStream } from "../useCameraStream";
import type { RoomConnection } from "../useRoom";

export const STATUS_TEXT: Record<ShownStatus, string> = {
  starting: "Starting",
  ready: "Ready",
  "no-board": "Board not in view",
  paused: "Camera paused",
  error: "Detector error",
  unavailable: "Camera unavailable",
};

const TONE: Record<ShownStatus, "ok" | "neutral" | "bad"> = {
  starting: "neutral",
  ready: "ok",
  "no-board": "bad",
  paused: "bad",
  error: "bad",
  unavailable: "bad",
};

/** Over the picture. Not for a lost board: people need the picture to aim. */
const OVER_PICTURE: Partial<Record<ShownStatus, string>> = {
  paused: "Not scoring. If this stays, reload the page.",
  error: "Not scoring. See Camera settings.",
  unavailable: "Not scoring. See Camera settings.",
};

const HINT_TEXT: Record<SpotHint, string> = {
  far: "The board is small in the picture, so the phone may lose it. Move the phone closer.",
  steep: "The phone sees the board at a steep angle, so scores may be less accurate. Move it more to the front.",
};

/** Same as in app.css: there the settings are below the first screen. */
const LANDSCAPE = "(orientation: landscape) and (max-height: 500px)";

function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (changed) => {
      const media = matchMedia(query);
      media.addEventListener("change", changed);
      return () => media.removeEventListener("change", changed);
    },
    () => matchMedia(query).matches,
  );
}

/**
 * The camera page while the camera model scores: the picture at the top, small beside the score during a game, and
 * large for aiming when there is none. `children`: the visit's darts, the board and the buttons.
 */
export function CameraModelPage({
  code,
  room,
  game,
  useModel,
  detector,
  onVideo,
  drawn,
  log,
  training,
  source,
  children,
}: {
  code: string;
  room: RoomConnection;
  game: GameState | null;
  /** False while the page still checks whether this server has the model. */
  useModel: boolean;
  detector: { status: DetectorStatus; message: string | null };
  onVideo: (v: HTMLVideoElement | null) => void;
  /** The board as the model sees it. */
  drawn: DrawnBoard;
  log: CameraLog;
  training: Training | null;
  source: ReactNode;
  children: ReactNode;
}) {
  const playing = game !== null && !game.finished;
  const { video, error } = useCameraStream(useModel, onVideo);
  const landscape = useMedia(LANDSCAPE);
  const detected = useShownStatus(useModel ? detector.status : "starting", playing);
  const status: ShownStatus = error !== null || !cameraAllowed() ? "unavailable" : detected;
  const signs = <CameraSigns log={log} training={training} />;
  const { testEvening } = room;

  return (
    <main className="phone camera-model" data-state={playing ? "playing" : "aiming"}>
      <div className="camera-screen">
        <div className="camera-bar">
          <div className="camera-bar__room">
            <PhoneBar
              code={code}
              room={room}
              context={testEvening ? "Test evening" : "Camera"}
              offlineLine="Offline · scores are safe"
            />
          </div>
          {landscape && signs}
        </div>
        {/* The picture keeps its place in the page: a new video element would restart the camera. */}
        <div className="camera-top">
          <Picture video={video} status={status} drawn={drawn} playing={playing} testEvening={testEvening} />
          <div className="camera-side">
            <p className="camera-status" role="status">
              <span className={`dot dot--${TONE[status]}`} aria-hidden="true" />
              <span data-testid="detector-status">
                {testEvening && status === "ready" ? "Watching, not scoring" : STATUS_TEXT[status]}
              </span>
            </p>
            {playing ? (
              <div>
                <h2 className="camera-name" data-testid="camera-player">
                  {game.log.config.players[game.currentPlayer]}
                  <span className="k-sr"> to throw</span>
                </h2>
                <PlayerScore game={game} />
              </div>
            ) : game ? (
              <GameResult game={game} as="h2" className="phone-title" />
            ) : (
              <Aim status={status} hints={drawn.hints} testEvening={testEvening} />
            )}
          </div>
        </div>
        {children}
      </div>
      <div className="camera-settings">
        <details data-testid="camera-settings">
          <summary>Camera settings</summary>
          <div className="stack">
            {source}
            {!testEvening && (
              <p className="muted">
                Camera scoring is experimental and makes mistakes: check each dart, and tap the board to add one it
                missed. Correct a wrong one from a remote.
              </p>
            )}
            {!cameraAllowed() ? (
              <p role="alert" data-testid="camera-insecure">
                The camera needs a secure (HTTPS) connection. See the self-hosting guide for HTTPS options.
              </p>
            ) : (
              error !== null && <p role="alert">Camera unavailable: {error}</p>
            )}
            {useModel && detector.message && (
              <p
                className="muted"
                data-testid="detector-message"
                role={detector.status === "error" ? "alert" : undefined}
              >
                {detector.message}
              </p>
            )}
            <TrainingSwitch training={training} room={room} />
            <CameraLogPanel log={log} available={useModel} />
          </div>
        </details>
        {!landscape && signs}
      </div>
    </main>
  );
}

interface Aiming {
  status: ShownStatus;
  hints: DrawnBoard["hints"];
  testEvening: boolean;
}

function Aim({ status, hints, testEvening }: Aiming) {
  const about = testEvening ? <AboutTest /> : <Warning />;
  return (
    <>
      {status === "ready" ? (
        <p>
          If the real 20 is between the long lines and the others lie on the wires, start a game. If not, move the
          phone.
        </p>
      ) : (
        (status === "no-board" || status === "starting") && (
          <p>Aim at the bull, with the whole board in view. Still not found? Move closer, or more to the front.</p>
        )
      )}
      <ErrorBoundary instead={about}>
        <Hint status={status} hints={hints} otherwise={about} />
      </ErrorBoundary>
    </>
  );
}

/** What would help the camera to see the board better, or else what to know about it. */
function Hint({ status, hints, otherwise }: Omit<Aiming, "testEvening"> & { otherwise: ReactNode }) {
  const found = useSyncExternalStore(hints.subscribe, hints.current);
  const hint = status === "ready" ? found : null;
  useEffect(() => hints.restart(), [hints, status]);
  return (
    <>
      <p className="camera-hint" role="status" data-testid="camera-hint">
        {hint && HINT_TEXT[hint]}
      </p>
      {!hint && otherwise}
    </>
  );
}

function AboutTest() {
  return (
    <p className="camera-warning is-test">
      Test evening: the camera only watches and its darts don't count. Score every dart on a remote.
    </p>
  );
}

function Warning() {
  return (
    <p className="camera-warning">
      Experimental: check each dart. Tap the board to add one it missed; correct a wrong one from a remote.
    </p>
  );
}

/** The camera's picture, cut to the square in which the model looks for the board. */
function Picture({
  video,
  status,
  drawn,
  playing,
  testEvening,
}: {
  video: RefObject<HTMLVideoElement | null>;
  status: ShownStatus;
  drawn: DrawnBoard;
  playing: boolean;
  testEvening: boolean;
}) {
  const [frame, setFrame] = useState<FrameSize | null>(null);
  const picture = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(picture.current!);
    return () => observer.disconnect();
  }, []);
  const problem = OVER_PICTURE[status];
  const over = testEvening ? problem?.replace("Not scoring.", "Not watching.") : problem;
  const dimmed = over !== undefined || status === "starting";
  // The camera's picture can change shape when the phone is turned.
  const measure = ({ currentTarget: v }: { currentTarget: HTMLVideoElement }) => {
    if (v.videoWidth) setFrame({ width: v.videoWidth, height: v.videoHeight });
  };
  return (
    <div ref={picture} className={`camera-picture is-${TONE[status]}`} data-dimmed={dimmed}>
      <video
        ref={video}
        style={frame ? framePlace(frame) : undefined}
        playsInline
        muted
        onLoadedMetadata={measure}
        onResize={measure}
        aria-label="Camera picture"
        data-testid="camera-video"
      />
      {frame && !dimmed && (
        <ErrorBoundary instead={null}>
          <BoardLines board={drawn} frame={frame} width={width} playing={playing} darts={!testEvening} />
        </ErrorBoundary>
      )}
      {over && (
        <p className="camera-picture__text" role={status === "paused" ? undefined : "alert"}>
          {over}
        </p>
      )}
    </div>
  );
}
