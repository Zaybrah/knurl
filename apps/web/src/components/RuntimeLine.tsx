import type { Runs } from "../onnxRuntime";
import { useRuns } from "../useRuns";

const WHY: Partial<Record<NonNullable<Runs["why"]>, string>> = {
  browser: "This browser can't run it",
  start: "It didn't start",
};

/**
 * Under Camera settings, when the address asks for a build of ONNX Runtime: which one runs. By what runs: that stays so in
 * another room, for as long as the page isn't loaded again.
 */
export function RuntimeLine() {
  const { build, instead, why, asked } = useRuns();
  if (!asked) return null;
  return (
    <p className="muted" data-testid="runtime-build">
      {instead && why
        ? `Test of the ${instead} build. ${WHY[why]}, so this page uses the ${build} build.`
        : `Test: this page uses the ${build} build.`}
    </p>
  );
}
