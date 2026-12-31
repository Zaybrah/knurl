import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import { useAfter } from "../counting";
import { mayAsk } from "../training/phone";
import type { Training } from "../training/useTraining";
import { ErrorBoundary } from "./ErrorBoundary";
import type { Answer } from "./TrainingAsk";

const TrainingAsk = lazy(() => import("./TrainingAsk"));

/** So long it has said "Board found": then whoever set up the phone is done, and still stands beside it. */
const CALM_MS = 5000;
/** How long what it says after an answer stays. */
const SAID_MS = 10_000;

/**
 * Whether this phone's pictures may train the camera, below everything else, so that nothing moves for it. `calm`: the board
 * is found, nobody plays, and nothing else asks for attention. Without an answer nothing is sent, and nobody has to answer.
 */
export function PicturesQuestion({ training, calm }: { training: Training; calm: boolean }) {
  const { asks, room, known } = useSyncExternalStore(training.subscribe, training.current);
  const [answer, setAnswer] = useState<Answer | null>(null);
  // Nobody is there in a browser that a program runs: our own tests and checks must never say yes by themselves.
  const wants = calm && asks && room && !known && answer === null && !navigator.webdriver && mayAsk();
  const isTime = useAfter(wants ? "calm" : null, CALM_MS);
  const isRead = useAfter(answer, SAID_MS);
  if (!(isTime || (answer && !isRead && calm))) return null;
  return (
    <ErrorBoundary instead={null}>
      <Suspense>
        <TrainingAsk training={training} answer={answer} onAnswer={setAnswer} />
      </Suspense>
    </ErrorBoundary>
  );
}
