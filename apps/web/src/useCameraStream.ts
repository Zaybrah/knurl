import { useEffect, useRef, useState, type RefObject } from "react";
import { CAMERA_SIZE } from "./cameraSize";

/** When something keeps pausing the video, the page starts it again at most this often. */
const PLAY_EVERY_MS = 1000;

/** Browsers only give a page the camera over HTTPS (or on localhost). */
export const cameraAllowed = () => window.isSecureContext && !!navigator.mediaDevices;

/** The one on the back, whichever of those the browser chooses. */
export const usualCamera = {
  size: CAMERA_SIZE,
  open: (): Promise<MediaStream> =>
    navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", ...CAMERA_SIZE }, audio: false }),
};

/**
 * Plays the phone's back camera in the video element with this ref while `on`. `onVideo` gets the element once it
 * has a picture to give, and null when the camera stops. `error`: why there is no camera. `open`: another way to choose one,
 * the same function for as long as it stays the same camera. Its `signal` says that the page doesn't want one any more. When it
 * fails with `again`, this begins anew once the page is back in view.
 */
export function useCameraStream(
  on: boolean,
  onVideo: (v: HTMLVideoElement | null) => void,
  open: (signal: AbortSignal) => Promise<MediaStream> = usualCamera.open,
): { video: RefObject<HTMLVideoElement | null>; error: string | null } {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  /** How often it began anew. That takes the video of then: a page can show something else while there is no camera. */
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!on || !cameraAllowed()) return;
    let stream: MediaStream | null = null;
    let cancelled = false;
    const ending = new AbortController();
    const again = () => {
      if (document.visibilityState !== "visible") return;
      setError(null);
      setRound((n) => n + 1);
    };
    // Not the autoplay attribute: browsers pause such a video when it is scrolled out of view, and the model would
    // look at a frozen picture. It is only for a browser that doesn't allow play() without a tap.
    const v = video.current;
    let nextPlay = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const play = () => {
      clearTimeout(retry);
      if (cancelled || !v?.srcObject || document.visibilityState !== "visible") return;
      const wait = nextPlay - performance.now();
      if (wait > 0) return void (retry = setTimeout(() => v.paused && play(), wait));
      nextPlay = performance.now() + PLAY_EVERY_MS;
      v.play().catch((e: unknown) => {
        if (e instanceof DOMException && e.name === "NotAllowedError") v.autoplay = true;
      });
    };
    v?.addEventListener("pause", play);
    document.addEventListener("visibilitychange", play);
    open(ending.signal)
      .then((s) => {
        if (cancelled) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        if (video.current) {
          video.current.srcObject = s;
          play();
          onVideo(video.current);
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
        if ((e as { again?: unknown } | null)?.again === true) document.addEventListener("visibilitychange", again);
      });
    return () => {
      cancelled = true;
      ending.abort();
      document.removeEventListener("visibilitychange", again);
      clearTimeout(retry);
      v?.removeEventListener("pause", play);
      document.removeEventListener("visibilitychange", play);
      onVideo(null);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [on, onVideo, open, round]);

  return { video, error };
}
