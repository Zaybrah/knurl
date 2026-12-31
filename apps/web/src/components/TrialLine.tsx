import { Button } from "@knurl/ui";
import { useId, useState, useSyncExternalStore } from "react";
import { currentTrial, endTrial, subscribeTrial, type Trial } from "../whichModel";

export const useTrial = (): Trial | null => useSyncExternalStore(subscribeTrial, currentTrial, currentTrial);

/** "Thu 7 January" */
export const trialUntil = (until: number) =>
  new Date(until).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "long" }).replace(",", "");

const FAILED: Record<NonNullable<Trial["failed"]>, string> = {
  download:
    "The new camera model couldn't be downloaded, so this phone uses the usual one now. It tries again the next time you open this page.",
  start: "The new camera model doesn't work on this phone, so it uses the usual one.",
};

/** Under Camera settings, on a phone that tries another camera model: which one runs, and the way back. */
export function TrialLine({ playing }: { playing: boolean }) {
  const trial = useTrial();
  const [isOver, setOver] = useState(false);
  const about = useId();
  if (!trial || isOver) return null;
  // The usual one runs already, so nothing has to load again.
  if (trial.failed)
    return (
      <div className="extra-check" data-testid="model-trial">
        <p className="muted">{FAILED[trial.failed]}</p>
        <Button
          onClick={() => {
            endTrial();
            setOver(true);
          }}
        >
          Stop the trial
        </Button>
      </div>
    );
  return (
    <div className="extra-check" data-testid="model-trial">
      <p className="muted">
        This phone tries a new camera model until {trialUntil(trial.until)}. It can make other mistakes than the usual
        one, so check every turn.
      </p>
      <Button
        disabled={playing}
        aria-describedby={about}
        onClick={() => {
          endTrial();
          location.reload();
        }}
      >
        Back to the usual one
      </Button>
      <p id={about} className="muted">
        {playing ? "You can do this between games." : "This loads the page again."}
      </p>
    </div>
  );
}
