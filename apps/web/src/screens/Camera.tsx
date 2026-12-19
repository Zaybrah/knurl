import { manualDetector } from "@knurl/protocol/detector";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BoardSvg } from "../components/BoardSvg";
import { DartSlots } from "../components/DartSlots";
import { RoomUnavailable } from "../components/RoomUnavailable";
import { StatusBar } from "../components/StatusBar";
import { useDetector } from "../useDetector";
import { useRoom } from "../useRoom";

const STATUS_TEXT = {
  starting: "Starting…",
  ready: "Ready",
  "no-board": "Board not in view",
  error: "Detector error",
} as const;

/**
 * The camera role: a detector reports darts and takeouts to the room. Manual tapping is the first
 * detector; the camera model plugs in through the same Detector interface once it is published.
 */
export function Camera({ code }: { code: string }) {
  const room = useRoom(code, "camera");
  const { game, send } = room;
  const manual = useMemo(() => manualDetector(), []);
  const detector = useDetector(
    manual,
    null,
    useCallback(
      (e) => {
        if (e.type === "dart") send({ type: "throw", dart: e.dart, source: manual.id });
        else if (e.type === "takeout") send({ type: "takeout" });
      },
      [send, manual],
    ),
  );

  if (room.status === "no-room" || room.status === "room-full")
    return <RoomUnavailable code={code} status={room.status} />;
  const players = game?.log.config.players ?? [];
  const current = game && !game.finished ? game.turns[game.turnIndex] : undefined;

  return (
    <main className="camera">
      <StatusBar code={code} room={room} />
      <section aria-label="Scoring source" className="row">
        <label>
          Scoring{" "}
          <select aria-label="Scoring source" value="manual" onChange={() => {}}>
            <option value="manual">{manual.label}</option>
            <option value="model" disabled>
              Camera model (not installed yet)
            </option>
          </select>
        </label>
        <span data-testid="detector-status">{STATUS_TEXT[detector.status]}</span>
      </section>
      <p className="hint">
        Automatic camera scoring is experimental and its model is not published yet. Until then, this phone scores by
        tapping the board.
      </p>
      {!game ? (
        <p>Waiting for a game to start on the scoreboard or a remote…</p>
      ) : game.finished ? (
        <h2 data-testid="winner">{players[game.winner!]} wins!</h2>
      ) : (
        <>
          <h2 data-testid="camera-player">{players[game.currentPlayer]} to throw</h2>
          {current && <DartSlots turn={game.turnIndex} darts={current.darts} label="This turn" />}
          <BoardSvg onTap={(t) => manual.tap({ segment: t.segment, x: t.x, y: t.y })} />
          <div className="actions">
            <button type="button" onClick={() => manual.tap({ segment: "MISS" })}>
              Miss
            </button>
            <button type="button" className={game.turnClosed ? "primary" : undefined} onClick={() => manual.takeout()}>
              Darts out
            </button>
          </div>
        </>
      )}
      <CameraPreview />
    </main>
  );
}

/** Optional live preview, to find a good spot for the phone before camera scoring arrives. */
function CameraPreview() {
  const [on, setOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!on) return;
    let stream: MediaStream | null = null;
    let cancelled = false;
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment" }, audio: false })
      .then((s) => {
        if (cancelled) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        if (video.current) video.current.srcObject = s;
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
        setOn(false);
      });
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [on]);

  if (!window.isSecureContext || !navigator.mediaDevices) {
    return (
      <p className="hint" data-testid="camera-insecure">
        The camera needs a secure (HTTPS) connection. See the self-hosting guide for HTTPS options.
      </p>
    );
  }
  return (
    <section aria-label="Camera preview">
      <button type="button" onClick={() => setOn(!on)}>
        {on ? "Hide camera preview" : "Show camera preview"}
      </button>
      {error && <p role="alert">Camera unavailable: {error}</p>}
      {on && <video ref={video} autoPlay playsInline muted style={{ width: "100%", maxWidth: 480 }} />}
    </section>
  );
}
