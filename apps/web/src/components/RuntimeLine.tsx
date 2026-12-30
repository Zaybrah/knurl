import { useSyncExternalStore } from "react";
import { askedBuild, currentRuns, type Runs, subscribeRuns } from "../onnxRuntime";

const WHY: Record<NonNullable<Runs["why"]>, string> = {
  browser: "This browser can't run it",
  start: "It didn't start",
  broke: "It stopped working",
};

/** Under Camera settings, only on a page whose address asks for a build of ONNX Runtime: which one runs. */
export function RuntimeLine() {
  const { build, instead, why } = useSyncExternalStore(subscribeRuns, currentRuns);
  if (!askedBuild()) return null;
  return (
    <p className="muted" data-testid="runtime-build">
      {instead && why
        ? `Test of the ${instead} build. ${WHY[why]}, so this page uses the usual one (${build}).`
        : `Test: this page uses the ${build} build${build === "asyncify" ? ", the usual one" : ""}.`}
    </p>
  );
}
