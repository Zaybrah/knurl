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
 * Whether what it says after an answer is still there. Once it's gone it stays gone: it would push down the settings below it
 * when somebody opens them. But while it is there and they are open, it waits, or they would move up.
 */
export const staysSaid = (
  is: boolean,
  { calm, isRead, settingsOpen }: { calm: boolean; isRead: boolean; settingsOpen: boolean },
): boolean => is && calm && (!isRead || settingsOpen);

/**
 * Whether this phone's pictures may train the camera, below everything else, so that nothing moves for it. `calm`: the board
 * is found, nobody plays, and nothing else asks for attention. Without an answer nothing is sent, and nobody has to answer.
 * `settingsOpen`: Camera settings, which are right below it. It doesn't come then, or they would move under somebody's
 * finger; and once it's there it stays, for the same reason.
 */
export function PicturesQuestion({
  training,
  calm,
  settingsOpen,
}: {
  training: Training;
  calm: boolean;
  settingsOpen: boolean;
}) {
  const { asks, room, known } = useSyncExternalStore(training.subscribe, training.current);
  const [answer, setAnswer] = useState<Answer | null>(null);
  /** A yes that is on its way, or that didn't work. Until then the phone can already have become one that isn't asked. */
  const [yes, setYes] = useState<"asked" | "failed" | null>(null);
  const [isShown, setShown] = useState(false);
  const [isSaid, setSaid] = useState(false);
  // Nobody is there in a browser that a program runs: our own tests and checks must never say yes by themselves.
  const wants = calm && asks && room && !known && answer === null && !navigator.webdriver && mayAsk();
  const isTime = useAfter(wants && (isShown || !settingsOpen) ? "calm" : null, CALM_MS);
  if (isTime !== isShown) setShown(isTime);
  if (yes === "failed" && !calm) setYes(null);
  const isRead = useAfter(answer, SAID_MS);
  const isStillSaid = staysSaid(isSaid, { calm, isRead, settingsOpen });
  if (isStillSaid !== isSaid) setSaid(isStillSaid);
  if (!(isTime || yes || isStillSaid)) return null;
  return (
    <ErrorBoundary instead={null}>
      <Suspense>
        <TrainingAsk
          training={training}
          answer={answer}
          onAnswer={(next) => {
            setYes(null);
            setAnswer(next);
            setSaid(true);
          }}
          onYes={setYes}
        />
      </Suspense>
    </ErrorBoundary>
  );
}
