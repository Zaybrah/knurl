import { Button } from "@knurl/ui";
import { useEffect, useRef, type ReactNode } from "react";
import type { CountsHere, CountsHereState } from "../counts/computer";

type Press = "cancel" | "close" | "stop" | "again" | "webcam";
interface Says {
  title: string;
  text: string;
  /** People compare it with what the phone asks. */
  number?: number | null;
  more?: string;
  presses: Press[];
}

/** What the panel says, in the order in which things happen. `playing`: the phone doesn't ask during a game. */
export function panelSays(state: CountsHereState, playing: boolean, isFirefox: boolean): Says {
  const { is, number, cameras, yes, no, phones, isApart } = state;
  const it = `This is computer ${number ?? "…"}.`;
  switch (is) {
    case "loading":
      return {
        title: "Can this computer count?",
        text: "It downloads the camera model and tries how fast it is. That takes a moment.",
        presses: ["cancel"],
      };
    case "failed":
      return {
        title: "It doesn't work in this browser",
        text: "Try it in Chrome or Edge on this computer. The phone goes on counting.",
        presses: ["close"],
      };
    case "slow":
      return isFirefox
        ? {
            title: "Too slow in this browser",
            text: "Chrome or Edge on this computer may be fast enough. Open this room there and try again. The phone goes on counting.",
            presses: ["close"],
          }
        : {
            title: "This computer is too slow",
            text: "It can't look often enough to count darts. The phone goes on counting.",
            presses: ["close"],
          };
    case "taken":
      return {
        title: "Another tab counts now",
        text: "This room is open twice on this computer. Close this tab, or go on in the other one.",
        presses: ["close"],
      };
    case "stopped":
      return { title: "Stopped", text: "The phone goes on counting.", presses: ["close"] };
    case "offers":
  }
  if (cameras === 0)
    return {
      title: "No camera phone yet",
      text: "Scan the code with a phone, and choose Camera there.",
      presses: ["webcam", "close"],
    };
  if (yes > 0 && isApart && phones === 0)
    return {
      title: "Can't reach the phone",
      text: "Put both on the same Wi-Fi, not a guest network. The phone goes on counting.",
      presses: ["again", "close"],
    };
  if (yes > 0)
    return {
      title: `Computer ${number ?? "…"} counts during games`,
      text: "Keep this page open and in view. If it closes, the phone goes on by itself.",
      presses: ["close", "stop"],
    };
  if (no === cameras)
    return {
      title: "The phone said no",
      text: "It goes on counting by itself. You can still choose this computer there, under Camera settings.",
      presses: ["close", "stop"],
    };
  return {
    title: "Say yes on the camera phone",
    number,
    text: playing
      ? `${it} On the phone, open Camera settings and choose it there.`
      : `${it} The phone asks about that number.`,
    more: "It counts with the same model as the phone, so don't expect better scores yet.",
    presses: ["close", "stop"],
  };
}

/** In the top bar during a game. Null: another text there says what to do. `nothing`: no camera counts now. */
export function barSays(
  { is, cameras, yes, no, counting }: CountsHereState,
  nothing: boolean,
): { text: string; isHere: boolean } | null {
  if (is !== "offers" || cameras === 0 || nothing) return null;
  if (counting > 0)
    return {
      text: counting < cameras ? `Counting for ${counting} of ${cameras} phones` : "Counting here",
      isHere: true,
    };
  return { text: yes > 0 || no === cameras ? "The phone counts" : "Waiting for the phone", isHere: false };
}

/** In the middle of the screen with the score, after somebody pressed for it. Closing it stops nothing. */
export function CountsPanel({
  counts,
  state,
  playing,
  camera,
  onClose,
  onStop,
}: {
  counts: CountsHere;
  state: CountsHereState;
  playing: boolean;
  /** The address of the camera page of this room. */
  camera: string;
  onClose: () => void;
  onStop: () => void;
}) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = box.current!;
    if (!dialog.open) dialog.showModal();
  }, []);
  const { title, number, text, more, presses } = panelSays(state, playing, navigator.userAgent.includes("Firefox/"));
  const buttons: Record<Press, ReactNode> = {
    cancel: <Button onClick={onStop}>Cancel</Button>,
    close: <Button onClick={onClose}>Close</Button>,
    stop: <Button onClick={onStop}>Stop counting here</Button>,
    again: <Button onClick={() => counts.tryAgain()}>Try again</Button>,
    webcam: null,
  };
  return (
    <dialog
      ref={box}
      className="counts-panel"
      aria-labelledby="counts-title"
      data-testid="counts-panel"
      onClose={onClose}
    >
      <div role="status">
        <h2 id="counts-title">{title}</h2>
        {number != null && <p className="counts-panel__number">{number}</p>}
        <p>{text}</p>
        {more && <p className="muted">{more}</p>}
      </div>
      {presses.includes("webcam") && (
        <section>
          <p>
            <b>Does this computer have a webcam that can see the board?</b> Then it can count without a phone.
          </p>
          <Button onClick={() => window.open(camera, "_blank", "popup,width=480,height=900")}>Use the webcam</Button>
          <p className="muted">It opens in a second window. Keep both in view.</p>
        </section>
      )}
      <div className="counts-panel__buttons">
        {presses.map((press) => buttons[press] && <span key={press}>{buttons[press]}</span>)}
      </div>
    </dialog>
  );
}
