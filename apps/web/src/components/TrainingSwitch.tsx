import { lazy, Suspense, useEffect } from "react";
import type { Training } from "../training/useTraining";
import type { RoomConnection } from "../useRoom";
import { ErrorBoundary } from "./ErrorBoundary";

const TrainingPanel = lazy(() => import("./TrainingPanel"));

/** `tapping`: this phone scores by tapping, so it makes no pictures. Those that wait are still sent. */
export function TrainingSwitch({
  training,
  room,
  tapping = false,
}: {
  training: Training | null;
  room: RoomConnection;
  tapping?: boolean;
}) {
  if (!training) return null;
  return (
    <ErrorBoundary instead={<NoSwitch training={training} />}>
      <Suspense>
        <TrainingPanel training={training} room={room} tapping={tapping} />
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
