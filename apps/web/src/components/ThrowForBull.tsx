import type { Bull } from "@knurl/protocol";
import { Button, cx } from "@knurl/ui";
import { useLayoutEffect, useMemo } from "react";
import { cut } from "../askFirst";
import {
  afterName,
  brassPlayers,
  bullOnRemote,
  bullOnTv,
  bullStep,
  distanceText,
  isMeasuring,
  showsDistances,
} from "../bullTexts";
import { doubleTap } from "../computersTurn";
import { useAfter } from "../counting";
import { BULL, type RoomConnection } from "../useRoom";

type Does = "starts" | "again" | "skip" | "now" | "setup";

/** The server decides 2 seconds after the last dart. When it takes longer than this, people have to do something. */
const LONG_MS = 4000;

/**
 * What people can press. For a moment after something else came under the finger it does nothing: the list comes where Start
 * game was, and Start now where Skip was.
 */
function useSay(bull: Bull, send: RoomConnection["send"]) {
  const step = bullStep(bull);
  const place = `${bull.id} ${bull.round} ${step === "starts" || step === "asks" ? step : ""}`;
  const rest = useMemo(() => doubleTap(), []);
  useLayoutEffect(() => rest.begins(), [place, rest]);
  return (does: Does, player?: number) => {
    if (!rest.isOver()) return false;
    send({ type: "bull", id: BULL, bull: bull.id, round: bull.round, does, ...(player !== undefined && { player }) });
    return true;
  };
}

/** Whoever taps a name says who was closest, and that player starts. */
function Names({ bull, disabled, onName }: { bull: Bull; disabled: boolean; onName: (player: number) => void }) {
  const brass = brassPlayers(bull);
  const distances = showsDistances(bull);
  const { players } = bull.config;
  return (
    <ul className="bull-names" data-many={players.length >= 4 || undefined}>
      {players.map((name, i) => (
        <li key={i}>
          <button
            type="button"
            className={cx(
              "k-btn k-btn--secondary k-btn--block bull-name",
              brass.includes(i) && "is-brass",
              bull.round > 0 && !bull.throwers.includes(i) && "is-out",
            )}
            disabled={disabled}
            onClick={() => onName(i)}
          >
            <span className="bull-name__text">
              {name}
              <span className="k-sr">{afterName(bull, i)}</span>
            </span>
            {distances && (
              <span className="bull-name__mm" aria-hidden="true">
                {distanceText(bull.distances[i]!)}
              </span>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Buttons({
  bull,
  disabled,
  say,
  tv,
}: {
  bull: Bull;
  disabled: boolean;
  say: ReturnType<typeof useSay>;
  tv?: true;
}) {
  const size = tv ? { className: "tv-btn" } : { block: true };
  return (
    <>
      {bull.asks && (
        <Button {...size} disabled={disabled} onClick={() => say("again")}>
          Throw again
        </Button>
      )}
      {bull.starts === undefined ? (
        <Button {...size} variant="ghost" disabled={disabled} onClick={() => say("skip")}>
          Skip, {cut(bull.config.players[0]!)} starts
        </Button>
      ) : (
        <Button {...size} variant="primary" disabled={disabled} onClick={() => say("now")}>
          Start now
        </Button>
      )}
    </>
  );
}

/** Quieter than the buttons. `onSetup`: the form opens on this device. */
function BackToSetup({
  disabled,
  say,
  onSetup,
  className = "",
}: {
  disabled: boolean;
  say: ReturnType<typeof useSay>;
  onSetup: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={cx("link-more", className)}
      disabled={disabled}
      onClick={() => say("setup") && onSetup()}
    >
      Back to setup
    </button>
  );
}

/** On a remote and a camera phone. `titled`: the remote also says what is going on. The camera page has its own place for it. */
export function BullChoice({
  bull,
  room,
  titled = false,
  onSetup,
}: {
  bull: Bull;
  room: Pick<RoomConnection, "send" | "status">;
  titled?: boolean;
  /** Given on a device that sets up games. */
  onSetup?: () => void;
}) {
  const say = useSay(bull, room.send);
  const { title, line, label, live } = bullOnRemote(bull);
  const disabled = room.status !== "open";
  return (
    <section className="bull-choice" aria-label="Throw for the bull">
      {titled && (
        <div>
          <h1 className="phone-title" data-testid="bull-title">
            {title}
          </h1>
          {line && <p>{line}</p>}
        </div>
      )}
      <p className="k-sr" aria-live="polite">
        {live}
      </p>
      <p className="bull-label">
        {/* Each sentence stays on one line where there is room for that. */}
        {label.map((text) => (
          <span key={text}>{text} </span>
        ))}
      </p>
      <Names bull={bull} disabled={disabled} onName={(i) => say("starts", i)} />
      <Buttons {...{ bull, disabled, say }} />
      {onSetup && <BackToSetup {...{ disabled, say, onSetup }} />}
    </section>
  );
}

/** Below the bar of the TV, as after a leg. `where`: what people can press. */
export function BullStage({
  bull,
  room,
  where,
  onSetup,
}: {
  bull: Bull;
  room: Pick<RoomConnection, "send" | "status">;
  where: "remote" | "phone" | "here";
  onSetup: () => void;
}) {
  const say = useSay(bull, room.send);
  const isLong = useAfter(isMeasuring(bull) ? `${bull.id} ${bull.round}` : null, LONG_MS);
  const { title, line, warns, isQuiet } = bullOnTv(bull, where, isLong);
  const disabled = room.status !== "open";
  return (
    <div className="tv-won tv-bull">
      <section aria-label="Throw for the bull">
        <span className="tv-state">Throw for the bull</span>
        <h1 data-testid="bull-title">{title}</h1>
        <p className="tv-text" aria-live="polite">
          {line}
        </p>
        {warns && <p className={cx("tv-text tv-bull__warns", isQuiet && "is-quiet")}>{warns}</p>}
        <Names bull={bull} disabled={disabled} onName={(i) => say("starts", i)} />
        <div className="row tv-bull__row">
          <Buttons {...{ bull, disabled, say }} tv />
          <BackToSetup {...{ disabled, say, onSetup }} className="tv-text" />
        </div>
      </section>
    </div>
  );
}
