import { useEffect, useState } from "react";
import type * as TrialModule from "./trial";

export type Trial = typeof TrialModule;

/**
 * A computer that looks for camera phones is only there with something behind the address of the score page, to try it on a
 * real evening: /r/K7QP2M/scoreboard?counts. Camera phones in that room ask about it by themselves, and nothing goes to it
 * before a yes. Null without that, or when it can't be loaded: then the page is as it always is.
 */
export function useTrial(name: "counts"): Trial | "loading" | null {
  const [trial, setTrial] = useState<Trial | "loading" | null>(() =>
    new URLSearchParams(location.search).has(name) ? "loading" : null,
  );
  useEffect(() => {
    if (trial !== "loading") return;
    let isOver = false;
    const is = (now: Trial | null) => {
      if (!isOver) setTrial(now);
    };
    import("./trial").then(is, () => is(null));
    return () => void (isOver = true);
  }, [trial]);
  return trial;
}
