import { useEffect, useState } from "react";
import { TrainingError, trainingPicture } from "./trainingApi";

export type LoadedPicture = { kind: "loading" } | { kind: "done"; url: string } | { kind: "failed" };

/**
 * A picture of the server, fetched with the code because an `<img>` can't send it along. It is only in this page's
 * memory, and let go when it leaves the screen.
 */
export function useTrainingPicture(code: string, id: string, onLocked: () => void) {
  const [state, setState] = useState<{ of: string; picture: LoadedPicture }>({ of: "", picture: { kind: "loading" } });
  const [attempt, setAttempt] = useState(0);
  const of = `${id} ${attempt}`;
  useEffect(() => {
    const stop = new AbortController();
    let url: string | null = null;
    trainingPicture(code, id, stop.signal).then(
      (file) => {
        if (stop.signal.aborted) return;
        url = URL.createObjectURL(file);
        setState({ of, picture: { kind: "done", url } });
      },
      (e: unknown) => {
        if (stop.signal.aborted) return;
        if (e instanceof TrainingError && e.problem === "code") return onLocked();
        setState({ of, picture: { kind: "failed" } });
      },
    );
    return () => {
      stop.abort();
      if (url) URL.revokeObjectURL(url);
    };
    // `of` holds the picture and the attempt; a new `onLocked` is no reason to fetch again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, of]);
  const picture: LoadedPicture = state.of === of ? state.picture : { kind: "loading" };
  return { picture, retry: () => setAttempt((n) => n + 1) };
}
