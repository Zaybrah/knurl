import { Button } from "@knurl/ui";
import type { ReactNode } from "react";

/** Who enters the darts on this phone: a person who taps them in, or the camera model. */
export type Source = "manual" | "model";

export const SOURCE_NAME: Record<Source, string> = {
  model: "Let the camera count",
  manual: "Tap in the darts myself",
};

/** Asked once: the page can't start the camera by itself, because that downloads a lot and needs permission. */
export function WhoCounts({ onChoose }: { onChoose: (source: Source) => void }) {
  return (
    <section className="who-counts">
      <h1 className="phone-title">Who counts the darts?</h1>
      <div>
        <Button variant="primary" size="lg" block onClick={() => onChoose("model")} aria-describedby="who-camera">
          {SOURCE_NAME.model}
        </Button>
        <p id="who-camera">
          It sees your darts and enters them. This is experimental and it can miss some, so check the score. The first
          time, it downloads about 18 MB and asks to use the camera.
        </p>
      </div>
      <div>
        <Button size="lg" block onClick={() => onChoose("manual")} aria-describedby="who-tap">
          {SOURCE_NAME.manual}
        </Button>
        <p id="who-tap">The camera stays off. You tap each dart on this phone.</p>
      </div>
      <p className="muted">You can change this later.</p>
    </section>
  );
}

/** Why this phone's camera can't count, if it can't. */
export type NoCamera = "no-model" | "not-secure" | null;

const PANEL: Record<NonNullable<NoCamera>, { title: string; why: string }> = {
  "no-model": { title: "The camera can't count on this server", why: "Its model isn't installed." },
  "not-secure": { title: "The camera can't count here", why: "It needs a secure (HTTPS) connection." },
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
      <section className="tapping-panel" data-testid="tapping-panel">
        <h2>{why ? PANEL[why].title : "The camera isn't counting"}</h2>
        {text && <p>{text}</p>}
        {!why && (
          <Button block onClick={onCamera} disabled={!onCamera}>
            {SOURCE_NAME.model}
          </Button>
        )}
      </section>
    </>
  );
}
