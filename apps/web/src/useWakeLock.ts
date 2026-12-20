import { useEffect } from "react";

/** Keeps the screen on while `on` (scoreboard and camera), where the browser supports it. */
export function useWakeLock(on: boolean): void {
  useEffect(() => {
    if (!on || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    const request = () =>
      navigator.wakeLock.request("screen").then(
        (l) => {
          if (cancelled) void l.release();
          else lock = l;
        },
        () => {},
      );
    void request();
    // The lock is dropped when the page is hidden; take it again when it comes back.
    const onVisible = () => {
      if (document.visibilityState === "visible") void request();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release();
    };
  }, [on]);
}
