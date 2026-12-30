import { Button } from "@knurl/ui";
import { useId, useSyncExternalStore } from "react";
import { currentRuns, type Runs, subscribeRuns } from "../onnxRuntime";
import { plainUntil, withCardAgain } from "../openNote";

const WHY: Partial<Record<NonNullable<Runs["why"]>, string>> = {
  browser: "This browser can't run it",
  start: "It didn't start",
};

/**
 * Under Camera settings, about the build of ONNX Runtime that runs: when the address asks for one, and when the camera works
 * without the graphics card because the browser kept closing the page. By what runs: that stays so in another room, for as
 * long as the page isn't loaded again.
 */
export function RuntimeLine({ playing, onTry = () => location.reload() }: { playing: boolean; onTry?: () => void }) {
  const { build, instead, why, asked } = useSyncExternalStore(subscribeRuns, currentRuns, currentRuns);
  const about = useId();
  if (why === "closed") {
    const until = plainUntil();
    return (
      <div className="extra-check" data-testid="without-card">
        <p className="muted">
          The browser closed this page twice, soon after it opened. So
          {until !== null &&
            ` until ${new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}{" "}
          the camera works without this phone's graphics chip. That can be slower.
        </p>
        <Button
          disabled={playing}
          aria-describedby={about}
          onClick={() => {
            withCardAgain();
            onTry();
          }}
        >
          Use the graphics chip again
        </Button>
        <p id={about} className="muted">
          {playing ? "You can do this between games." : "This loads the page again."}
        </p>
      </div>
    );
  }
  if (!asked) return null;
  return (
    <p className="muted" data-testid="runtime-build">
      {instead && why
        ? `Test of the ${instead} build. ${WHY[why]}, so this page uses the ${build} build.`
        : `Test: this page uses the ${build} build.`}
    </p>
  );
}
