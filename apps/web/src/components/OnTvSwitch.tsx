import { Button } from "@knurl/ui";
import { Tv } from "lucide-react";
import { useSyncExternalStore } from "react";
import type { OnTv, OnTvState } from "../tvCamera/onTv";

const STOPPED = {
  slow: "Stopped for this game, so this phone can keep counting darts. It tries again in the next game.",
  "no-board": "The TV shows it again when the board is in view.",
  // The camera's own status says it.
  paused: null,
};
const FAILED = {
  unreachable: "Can't reach the TV. Put this phone and the TV on the same Wi-Fi, not a guest network.",
  "no-picture":
    "Connected, but the TV shows no picture. Reload the page on the TV, or try another browser there, such as Chrome or Edge.",
  unsupported: "This TV can't show live video.",
  "no-room": "The TV has no room for it in this game.",
};

/** How it goes, under the switch. */
export function onTvText({ on, sends, taken, tv }: OnTvState): string | null {
  if (!on) return taken ? "The other camera is on the TV now." : null;
  switch (tv.is) {
    case "off":
    case "waiting":
      return null;
    case "no-screen":
      return "No TV in this room yet.";
    case "connecting":
      return sends ? "Sending to the TV…" : "Connecting to the TV…";
    case "shown":
      return tv.otherScreens
        ? "On one screen now. To use another, close Knurl on that screen first."
        : "On the TV now.";
    case "dropped":
      return "The picture dropped out. Trying again…";
    case "given-up":
      return "The picture keeps dropping out. It tries again in the next game.";
    case "stopped":
      return STOPPED[tv.why];
    case "failed":
      return FAILED[tv.why];
  }
}

/** Under Camera settings, only while the camera counts: it has to know where the board is. */
export function OnTvSwitch({ onTv }: { onTv: OnTv }) {
  const state = useSyncExternalStore(onTv.subscribe, onTv.current);
  if (!state.available) return null;
  const canTryAgain = state.tv.is === "failed" && (state.tv.why === "unreachable" || state.tv.why === "no-picture");
  return (
    <section className="on-tv stack" aria-label="The camera on the TV" data-testid="on-tv">
      <label className="switch">
        <input type="checkbox" role="switch" checked={state.on} onChange={(e) => onTv.turn(e.target.checked)} />
        <b>Show on the TV</b>
      </label>
      <p className="muted">
        {state.on
          ? "The TV shows the board live during games. The video isn't saved. People at the board can be in view, so tell everyone you play with."
          : "Live video of the board during games, straight to the TV. The video isn't saved."}
      </p>
      <p role="status" data-testid="on-tv-line">
        {onTvText(state)}
      </p>
      {canTryAgain && <Button onClick={onTv.tryAgain}>Try again</Button>}
    </section>
  );
}

/**
 * By what leaves this phone, and not by what the TV says about it: people in front of the camera must never think that
 * it is off while it isn't.
 */
export function onTvSign({ on, available, sends, tv }: OnTvState): string | null {
  if (sends) return "On TV";
  if (!available || !on || tv.is === "off") return null;
  if (tv.is === "waiting") return "On TV during games";
  const over = tv.is === "failed" || tv.is === "given-up" || (tv.is === "stopped" && tv.why === "slow");
  return over ? "Not on TV" : "On TV soon";
}

/** On the camera's picture: whether others see it now. */
export function OnTvSign({ onTv }: { onTv: OnTv }) {
  const sign = onTvSign(useSyncExternalStore(onTv.subscribe, onTv.current));
  if (!sign) return null;
  return (
    <p className="on-tv-sign" data-testid="on-tv-sign">
      {sign === "Not on TV" ? <span className="dot dot--bad" aria-hidden="true" /> : <Tv aria-hidden="true" />}
      {sign}
    </p>
  );
}
