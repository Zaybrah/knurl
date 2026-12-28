import { useState } from "react";
import { notHere, type OtherHome } from "./homes";

/** `gone`: the other home has been away for a while. */
export function useNotHere(other: OtherHome | null, board: number | undefined, gone: boolean): string | null {
  const [seen, setSeen] = useState(false);
  if (other?.isThere && !seen) setSeen(true);
  return notHere(other, board, { gone, seen });
}
