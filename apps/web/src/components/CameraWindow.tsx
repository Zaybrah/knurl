import { Video } from "lucide-react";
import { useLayoutEffect, useRef, useSyncExternalStore, type CSSProperties } from "react";
import type { cameraPlace, OnScreen } from "../tvCamera/onScreen";
import type { Window } from "../tvCamera/watching";

const TEXT: Record<Extract<Window, { is: "text" }>["why"], string> = {
  unreachable: "Can't show the camera. Put the phone and this TV on the same Wi-Fi.",
  "no-picture": "No picture from the camera. Reload this page, or try another browser, such as Chrome or Edge.",
  lost: "Camera picture lost. Trying again…",
  slow: "The video stopped, so the camera can keep counting.",
  "no-board": "Board not in view",
  paused: "Camera paused",
};

/**
 * The phone's camera beside the score, or a text in the same place when it is gone. The video's element stays where it
 * is, also while there is nothing to see: some browsers stop a video that is moved or not on the page.
 */
export function CameraWindow({ onScreen, place }: { onScreen: OnScreen; place: ReturnType<typeof cameraPlace> }) {
  const window = useSyncExternalStore(onScreen.subscribe, onScreen.current);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const { video } = onScreen;
    box.current!.prepend(video);
    if (video.srcObject) video.play().catch(() => undefined);
    return () => video.remove();
  }, [onScreen]);
  const shows = place ? window.is : "nothing";
  return (
    <div
      ref={box}
      className="tv-camera"
      data-testid="tv-camera"
      data-shows={shows}
      data-place={place?.at}
      style={{ "--size": place?.size ?? 0 } as CSSProperties}
      aria-hidden={shows === "nothing"}
    >
      {shows === "picture" && (
        <span className="tv-camera__live">
          <Video aria-hidden="true" />
          Live
        </span>
      )}
      {shows === "text" && window.is === "text" && <p className="tv-camera__text">{TEXT[window.why]}</p>}
    </div>
  );
}
