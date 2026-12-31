import { Button } from "@knurl/ui";
import { useEffect, useId, useState } from "react";
import { clock } from "../clock";
import { plainUntil, withCardAgain } from "../openNote";
import { useRuns } from "../useRuns";

interface Props {
  playing: boolean;
  onTry?: () => void;
}

/** Under Camera settings, while the camera is slower because the browser closed the page twice. With the way back. */
export function ClosedTwice(props: Props) {
  // Only from then on is it known until when: the page opens before it hears how the last one ended.
  return useRuns().why === "closed" ? <Slower {...props} /> : null;
}

function Slower({ playing, onTry = () => location.reload() }: Props) {
  const [until, setUntil] = useState(plainUntil);
  const about = useId();
  useEffect(() => {
    if (until === null) return;
    // A page that stays open doesn't change by itself, but then it says something else.
    const timer = setTimeout(() => setUntil(plainUntil()), until - Date.now() + 1);
    return () => clearTimeout(timer);
  }, [until]);
  return (
    <div className="extra-check" data-testid="closed-twice">
      <p className="muted">
        This page closed by itself twice, probably because the phone ran out of memory. The camera now uses less of it,
        but it can be slower and miss more darts.{" "}
        {until === null
          ? "The next time you open this page, it tries full speed again."
          : `When you open this page after ${clock(until)}, it tries full speed again.`}
      </p>
      <Button
        disabled={playing}
        aria-describedby={about}
        onClick={() => {
          withCardAgain();
          onTry();
        }}
      >
        Try full speed again
      </Button>
      <p id={about} className="muted">
        {playing ? "You can do this between games." : "This loads the page again, and it can close again."}
      </p>
    </div>
  );
}
