import { Button } from "@knurl/ui";
import { useId, useSyncExternalStore } from "react";
import type { CheckProblem, ExtraCheck } from "../extraCheck";

const COULDNT = "The extra check of the 20 couldn't be loaded, so this phone asks you each time.";
const WHY: Record<CheckProblem, string> = {
  failed: `${COULDNT} It tries again by itself.`,
  "gave-up": COULDNT,
  missing: "This server doesn't have the extra check of the 20, so this phone asks you each time.",
  off: "The extra check of the 20 is off on this phone: the page closed by itself during it. So the phone asks you each time.",
};

/** Under Camera settings: why the page asks which number is the 20 each time. The question itself doesn't say it. */
export function ExtraCheckLine({
  extra,
  playing,
  onTry,
}: {
  extra: Pick<ExtraCheck, "subscribe" | "current">;
  /** The page can close again, and that would cost people their turn. */
  playing: boolean;
  onTry: () => void;
}) {
  const problem = useSyncExternalStore(extra.subscribe, extra.current);
  const about = useId();
  if (!problem) return null;
  return (
    <div className="extra-check" data-testid="extra-check">
      <p className="muted">{WHY[problem]}</p>
      {problem === "off" && (
        <>
          <Button disabled={playing} aria-describedby={about} onClick={onTry}>
            Try it again
          </Button>
          <p id={about} className="muted">
            {playing ? "You can do this between games." : "If the page closes again, it goes off again."}
          </p>
        </>
      )}
    </div>
  );
}
