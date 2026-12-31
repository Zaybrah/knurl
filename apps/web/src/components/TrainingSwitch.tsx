import { lazy, Suspense, useEffect, useSyncExternalStore } from "react";
import { offKey } from "../training/phone";
import type { Training } from "../training/useTraining";
import type { RoomConnection } from "../useRoom";
import { ErrorBoundary } from "./ErrorBoundary";

const TrainingPanel = lazy(() => import("./TrainingPanel"));
const TrainingVisitor = lazy(() => import("./TrainingVisitor"));

/** `tapping`: this phone scores by tapping, so it makes no pictures. Those that wait are still sent. */
export function TrainingSwitch({
  training,
  room,
  tapping = false,
}: {
  training: Training;
  room: RoomConnection;
  tapping?: boolean;
}) {
  const { known, visitor, asks } = useSyncExternalStore(training.subscribe, training.current);
  // Another phone than that the owner chose, which can also be turned on here. Not one that he, or its user, turned off.
  const isVisitor = visitor || (!known && (offKey()?.visitor ?? !offKey()));
  if (isVisitor ? !asks || (!known && tapping) : !known) return null;
  return (
    <ErrorBoundary instead={<NoSwitch training={training} />}>
      <Suspense>
        {isVisitor ? (
          <TrainingVisitor training={training} tapping={tapping} />
        ) : (
          <TrainingPanel training={training} room={room} tapping={tapping} />
        )}
      </Suspense>
    </ErrorBoundary>
  );
}

/** In place of the switch when it can't be loaded. Nothing is saved then. */
function NoSwitch({ training }: { training: Training }) {
  useEffect(() => {
    training.control("failed");
    return () => training.control("gone");
  }, [training]);
  return (
    <p role="alert" data-testid="training-no-switch">
      The switch for training pictures couldn't be loaded. Reload the page.
    </p>
  );
}
