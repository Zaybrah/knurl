import { useState } from "react";
import { useAfter } from "./counting";
import { OFFLINE_MS, whoWaits } from "./homes";

/** See whoWaits. It stays for a while after the last device of the other home is gone. */
export function useWhoWaits(waiting: Parameters<typeof whoWaits>[0], game: Parameters<typeof whoWaits>[1]) {
  const [wasIn, setWasIn] = useState(false);
  const isIn = waiting?.connected === true;
  const gone = useAfter(waiting && !isIn ? "gone" : null, OFFLINE_MS);
  if (isIn && !wasIn) setWasIn(true);
  else if (wasIn && !isIn && (gone || !waiting)) setWasIn(false);
  return whoWaits(waiting, game, wasIn && !gone);
}
