import { Button } from "@knurl/ui";
import { useEffect, useRef, useState, type RefObject } from "react";
import { reportError } from "../errors";
import { SeenPlace } from "../seenPlace";
import type { BoardPlace, Twenty } from "../twenty";
import { PART_MM, twentyLines, twentyPart } from "../twentyPicture";

/** Of the drawing itself: sharp at twice the width of a small phone. */
const WIDTH = 576;
const HEIGHT = (WIDTH * PART_MM.height) / PART_MM.width;
const DRAW_EVERY_MS = 100;

/** `readable`: the numbers are in the picture. `saysWhy`: nothing else on the page says that the camera isn't counting. */
export const twentyQuestion = ({ readable, saysWhy }: { readable: boolean; saysWhy: boolean }): string =>
  `${saysWhy ? "The camera isn't counting yet. " : ""}${
    readable
      ? "Which number is between the blue lines?"
      : "The numbers aren't in the picture: move the phone back a little."
  }`;

/**
 * Asks which number the camera takes for the 20, with that part of its picture large enough to read. An open question
 * with two equal answers: people press a "Yes" without looking. The advice comes after it, because the phone is often
 * straight already.
 */
export function IsThisThe20({
  twenty,
  video,
  question,
  saysWhy,
  away,
  onTwenty,
}: {
  twenty: Twenty;
  video: RefObject<HTMLVideoElement | null>;
  /** For the page, to bring the question into view. */
  question: RefObject<HTMLParagraphElement | null>;
  saysWhy: boolean;
  /** The board isn't in view, because someone moves the phone: only the advice shows, and stays where it is. */
  away: boolean;
  /** Someone read a 20: what they saw then. */
  onTwenty: (place: BoardPlace) => void;
}) {
  const [seen] = useState(() => new SeenPlace());
  const canvas = useRef<HTMLCanvasElement>(null);
  const advice = useRef<HTMLParagraphElement>(null);
  const [readable, setReadable] = useState(true);
  useEffect(() => {
    const draw = () => {
      const at = performance.now();
      if (!twenty.current().sees) return seen.shows(null, at);
      const [to, from, place] = [canvas.current!, video.current, twenty.place()];
      const matrix = from?.videoWidth && place ? twentyPart(place.points, place.frame, WIDTH) : null;
      setReadable(matrix !== null);
      // In closed settings nobody sees it.
      if (!matrix || to.offsetParent === null) return seen.shows(null, at);
      const context = to.getContext("2d")!;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, to.width, to.height);
      context.setTransform(...matrix);
      context.drawImage(from!, 0, 0, place!.frame.width, place!.frame.height);
      // The number is in the middle of it.
      const { top, bottom } = to.getBoundingClientRect();
      const middle = (top + bottom) / 2;
      seen.shows(middle > 0 && middle < innerHeight ? place : null, at);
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
  }, [twenty, video, seen]);
  const pressed = () => {
    const place = seen.read(performance.now());
    if (place) onTwenty(place);
  };
  const showAdvice = () => {
    advice.current!.focus({ preventScroll: true });
    advice.current!.scrollIntoView({ block: "nearest" });
  };
  return (
    <div className={away ? "the-20 is-away" : "the-20"} data-testid="is-this-the-20">
      <p
        ref={question}
        id="the-20-question"
        className="does-it-count"
        role="status"
        tabIndex={-1}
        data-testid="the-20-question"
      >
        {twentyQuestion({ readable, saysWhy })}
      </p>
      <div className="the-20__ask" hidden={!readable}>
        <div className="the-20__part" role="img" aria-label="The part of the board that the camera takes for the 20">
          <canvas ref={canvas} width={WIDTH} height={HEIGHT} />
          <svg viewBox={`0 0 ${PART_MM.width} ${PART_MM.height}`} aria-hidden="true">
            <path className="camera-lines__edge is-twenty" d={twentyLines} />
            <path className="camera-lines__line is-twenty" d={twentyLines} />
          </svg>
        </div>
        <p id="the-20-reminder" className="camera-reminder">
          Look closely: it decides every score.
        </p>
        <div
          className="the-20__answers"
          role="group"
          aria-labelledby="the-20-question"
          aria-describedby="the-20-reminder"
        >
          <Button onClick={pressed}>20</Button>
          <Button onClick={showAdvice}>Another number</Button>
        </div>
      </div>
      <p ref={advice} tabIndex={-1} data-testid="the-20-advice">
        Another number, or none to read? Put the phone straight, with the real 20 at the top of the picture. Does it
        have to stay on its side? Then turn off the rotation lock.
      </p>
    </div>
  );
}
