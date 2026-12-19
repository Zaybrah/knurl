import type { Detector, DetectorEvent, DetectorStatus } from "@knurl/protocol/detector";
import { useEffect, useRef, useState } from "react";

/** Runs a detector while the component is mounted (and the camera is ready, if it needs one). */
export function useDetector(
  detector: Detector<HTMLVideoElement>,
  video: HTMLVideoElement | null,
  onEvent: (e: DetectorEvent) => void,
): { status: DetectorStatus; message: string | null } {
  const [status, setStatus] = useState<DetectorStatus>("starting");
  const [message, setMessage] = useState<string | null>(null);
  const handler = useRef(onEvent);
  useEffect(() => {
    handler.current = onEvent;
  });

  useEffect(() => {
    if (detector.needsCamera && !video) return;
    const controller = new AbortController();
    detector
      .start({
        video,
        signal: controller.signal,
        emit: (e) => {
          if (e.type === "status") {
            setStatus(e.status);
            setMessage(e.message ?? null);
          }
          handler.current(e);
        },
      })
      .catch((err: unknown) => {
        setStatus("error");
        setMessage(String(err));
      });
    return () => {
      controller.abort();
      void detector.stop();
    };
  }, [detector, video]);

  return { status, message };
}
