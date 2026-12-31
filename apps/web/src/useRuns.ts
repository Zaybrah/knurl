import { useSyncExternalStore } from "react";
import { currentRuns, type Runs, subscribeRuns } from "./onnxRuntime";

/** Which build of ONNX Runtime runs, and why. */
export const useRuns = (): Runs => useSyncExternalStore(subscribeRuns, currentRuns, currentRuns);
