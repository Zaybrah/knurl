import { useSyncExternalStore } from "react";
import { askedBuild, currentRuns, type Runs, subscribeRuns } from "../onnxRuntime";

const WHY: Record<NonNullable<Runs["why"]>, string> = {
  browser: "This browser can't run it",
  start: "It didn't start",
  broke: "It stopped working",
};

/**
 * Under Camera settings: which build of ONNX Runtime runs, when it isn't the usual one or when the address asks for one. By
 * what runs: that stays so in another room, for as long as the page isn't loaded again.
 */
export function RuntimeLine() {
  const { build, instead, why } = useSyncExternalStore(subscribeRuns, currentRuns, currentRuns);
  if (build === "asyncify" && !instead && !askedBuild()) return null;
  return (
    <p className="muted" data-testid="runtime-build">
      {instead && why
        ? `Test of the ${instead} build. ${WHY[why]}, so this page uses the usual one (${build}).`
        : `Test: this page uses the ${build} build${build === "asyncify" ? ", the usual one" : ""}.`}
    </p>
  );
}
