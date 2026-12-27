import { Button } from "@knurl/ui";
import type { ReactNode } from "react";
import { TURNS_WRONG } from "../howGood";
import { reloadToLatest } from "../reload";

/** Who enters the darts on this phone: a person who taps them in, or the camera model. */
export type Source = "manual" | "model";

const TRY_CAMERA = "Try the camera";
/** In this order, with the first as the main button. A better model only changes this. */
const CHOICES: { source: Source; name: string; about: string }[] = [
  {
    source: "manual",
    name: "Tap in the darts myself",
    about: "Always works. You tap each dart on this phone, and the camera stays off.",
  },
  {
    source: "model",
    name: TRY_CAMERA,
    about: `It enters your darts for you, but it's experimental. On photos of one board it wasn't trained on, it made a mistake in ${TURNS_WRONG}. On your board or in a game it can do worse, so check every turn. The first time, it downloads about 18 MB and asks to use the camera.`,
  },
];
/** The same choice under Camera settings. */
export const SOURCES: { source: Source; name: string }[] = [
  { source: "model", name: "The camera counts (experimental)" },
  { source: "manual", name: "Tap in the darts myself" },
];

/** Asked once: the page can't start the camera by itself, because that downloads a lot and needs permission. */
export function WhoCounts({ onChoose }: { onChoose: (source: Source) => void }) {
  return (
    <section className="who-counts">
      <h1 className="phone-title">Who counts the darts?</h1>
      {CHOICES.map(({ source, name, about }, i) => (
        <div key={source}>
          <Button
            variant={i === 0 ? "primary" : "secondary"}
            size="lg"
            block
            onClick={() => onChoose(source)}
            aria-describedby={`who-${source}`}
          >
            {name}
          </Button>
          <p id={`who-${source}`}>{about}</p>
        </div>
      ))}
      <p className="muted">You can change this later.</p>
    </section>
  );
}

/** Why this phone's camera can't count, if it can't. */
export type NoCamera = "no-model" | "unchecked" | "not-secure" | "updated" | null;

const PANEL: Record<NonNullable<NoCamera>, { title: string; why: string }> = {
  "no-model": { title: "The camera can't count on this server", why: "Its model isn't installed." },
  unchecked: {
    title: "The camera isn't counting",
    why: "Couldn't check for the camera model. Reload the page to try again.",
  },
  "not-secure": { title: "The camera can't count here", why: "It needs a secure (HTTPS) connection." },
  // Its model is the one from before the update, and that file is gone.
  updated: { title: "Knurl was updated", why: "Reload this page to use the camera." },
};

/** While someone taps: that the camera isn't counting, and how to let it. `children`: the signs above it. */
export function TappingPanel({
  why,
  playing,
  onCamera,
  children,
}: {
  why: NoCamera;
  playing: boolean;
  /** Undefined while it isn't known yet whether it can. */
  onCamera: (() => void) | undefined;
  children?: ReactNode;
}) {
  const text = [why && PANEL[why].why, playing && "Tap each dart on the board below."].filter(Boolean).join(" ");
  return (
    <>
      {children}
      <section className="tapping-panel" data-playing={playing} data-testid="tapping-panel">
        <h2>{why ? PANEL[why].title : "The camera isn't counting"}</h2>
        {text && <p>{text}</p>}
        {!why && (
          <Button block onClick={onCamera} disabled={!onCamera}>
            {TRY_CAMERA}
          </Button>
        )}
        {why === "updated" && (
          <Button block onClick={() => void reloadToLatest()}>
            Reload
          </Button>
        )}
      </section>
    </>
  );
}
