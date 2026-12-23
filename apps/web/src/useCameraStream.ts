import { useEffect, useRef, useState, type RefObject } from "react";

/** When something keeps pausing the video, the page starts it again at most this often. */
const PLAY_EVERY_MS = 1000;

/**
 * Browsers often give 640x480 when no size is asked for. The model looks at a 640 px square with the board's
 * double ring about 483 px across; at 1080p the board has that detail once it fills about 45% of the short
 * side. A larger frame would only be scaled down. "ideal" lets a camera without this size give what it has.
 */
const CAMERA_SIZE = { width: { ideal: 1920 }, height: { ideal: 1080 } };

/** Browsers only give a page the camera over HTTPS (or on localhost). */
export const cameraAllowed = () => window.isSecureContext && !!navigator.mediaDevices;

/**
 * Plays the phone's back camera in the video element with this ref while `on`. `onVideo` gets the element once it
 * has a picture to give, and null when the camera stops. `error`: why there is no camera.
 */
export function useCameraStream(
  on: boolean,
  onVideo: (v: HTMLVideoElement | null) => void,
  onFail?: () => void,
): { video: RefObject<HTMLVideoElement | null>; error: string | null; clearError: () => void } {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const failed = useRef(onFail);
  useEffect(() => {
    failed.current = onFail;
  });

  useEffect(() => {
    if (!on || !cameraAllowed()) return;
    let stream: MediaStream | null = null;
    let cancelled = false;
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
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment", ...CAMERA_SIZE }, audio: false })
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
        failed.current?.();
      });
    return () => {
      cancelled = true;
      clearTimeout(retry);
      v?.removeEventListener("pause", play);
      document.removeEventListener("visibilitychange", play);
      onVideo(null);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [on, onVideo]);

  return { video, error, clearError: () => setError(null) };
}
