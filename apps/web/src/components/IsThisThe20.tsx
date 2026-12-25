import { Button } from "@knurl/ui";
import { useEffect, useRef, useState, type RefObject } from "react";
import { reportError } from "../errors";
import type { BoardPlace, Twenty } from "../twenty";
import { PART_MM, twentyLines, twentyPart } from "../twentyPicture";

/** Of the drawing itself: sharp at twice the width of a small phone. */
const WIDTH = 576;
const HEIGHT = (WIDTH * PART_MM.height) / PART_MM.width;
const DRAW_EVERY_MS = 100;

/**
 * The part of the camera's picture with the number that the camera takes for the 20, large enough to read, and a way to
 * say that it is right.
 */
export function IsThisThe20({
  twenty,
  video,
  onYes,
}: {
  twenty: Twenty;
  video: RefObject<HTMLVideoElement | null>;
  /** What people saw when they said so. */
  onYes: (place: BoardPlace | null) => void;
}) {
  const drawn = useRef<BoardPlace | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const draw = () => {
      const [to, from, place] = [canvas.current!, video.current, twenty.place()];
      const matrix = from?.videoWidth && place ? twentyPart(place.points, place.frame, WIDTH) : null;
      setVisible(matrix !== null);
      // In closed settings nobody sees it.
      if (!matrix || to.offsetParent === null) return;
      const context = to.getContext("2d")!;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, to.width, to.height);
      context.setTransform(...matrix);
      context.drawImage(from!, 0, 0, place!.frame.width, place!.frame.height);
      drawn.current = place;
    };
    const safely = () => {
      try {
        draw();
      } catch (e) {
        clearInterval(timer);
        reportError(e);
      }
    };
    const timer = setInterval(safely, DRAW_EVERY_MS);
    safely();
    return () => clearInterval(timer);
  }, [twenty, video]);
  return (
    <div className="the-20" data-testid="is-this-the-20">
      {!visible && <p>The numbers aren't in the picture. Move the phone back a little.</p>}
      <div className="the-20__ask" hidden={!visible}>
        <p>The camera takes this for the 20:</p>
        <div className="the-20__part" role="img" aria-label="The part of the board that the camera takes for the 20">
          <canvas ref={canvas} width={WIDTH} height={HEIGHT} />
          <svg viewBox={`0 0 ${PART_MM.width} ${PART_MM.height}`} aria-hidden="true">
            <path className="camera-lines__edge is-twenty" d={twentyLines} />
            <path className="camera-lines__line is-twenty" d={twentyLines} />
          </svg>
        </div>
        <Button block onClick={() => onYes(drawn.current)} aria-describedby="the-20-when">
          Yes, this is the 20
        </Button>
        <p id="the-20-when" className="muted">
          Another number? Then don't press this: every score would be wrong.
        </p>
      </div>
    </div>
  );
}
