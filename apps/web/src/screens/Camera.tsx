import { manualDetector } from "@knurl/protocol/detector";
import { Board, Button, DartSlots } from "@knurl/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PhoneBar } from "../components/Bars";
import { RoomUnavailable } from "../components/RoomUnavailable";
import { currentTurn, slotsFor } from "../format";
import { useDetector } from "../useDetector";
import { useRoom } from "../useRoom";
import { useWakeLock } from "../useWakeLock";

const STATUS_TEXT = {
  starting: "Starting",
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
  useWakeLock(true);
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
            value="manual"
            onChange={() => {}}
            className="input"
            style={{ minHeight: 32, border: 0, padding: 0, background: "transparent" }}
          >
            <option value="manual">{manual.label}</option>
            <option value="model" disabled>
              Camera model (not installed yet)
            </option>
          </select>
        </label>
      </div>
      <p className="muted">
        Automatic camera scoring is experimental and its model is not published yet. Until then, this phone scores by
        tapping the board.
      </p>
      {!game ? (
        <p className="muted">Waiting for a game to start on the scoreboard or a remote…</p>
      ) : game.finished ? (
        <h2 className="phone-title" data-testid="winner">
          {players[game.winner!]} wins
        </h2>
      ) : (
        <>
          <h2 className="remote-name" data-testid="camera-player">
            {players[game.currentPlayer]} to throw
          </h2>
          <DartSlots
            darts={slotsFor(current, game.kind)}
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
          if (!on) setError(null);
          setOn(!on);
        }}
      >
        {on ? "Hide camera view" : "Show camera view"}
      </Button>
      {error && <p role="alert">Camera unavailable: {error}</p>}
      {on && <video ref={video} className="camera-video" autoPlay playsInline muted />}
    </section>
  );
}
