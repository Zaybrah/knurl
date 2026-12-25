import { Button } from "@knurl/ui";
import { useEffect, useRef, useState, type RefObject } from "react";
import { reportError } from "../errors";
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
  onTwenty,
}: {
  twenty: Twenty;
  video: RefObject<HTMLVideoElement | null>;
  /** For the page, to bring the question into view. */
  question: RefObject<HTMLParagraphElement | null>;
  saysWhy: boolean;
  /** Someone read a 20: what they saw then. */
  onTwenty: (place: BoardPlace | null) => void;
}) {
  const drawn = useRef<BoardPlace | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const advice = useRef<HTMLParagraphElement>(null);
  const [readable, setReadable] = useState(true);
  useEffect(() => {
    const draw = () => {
      const [to, from, place] = [canvas.current!, video.current, twenty.place()];
      const matrix = from?.videoWidth && place ? twentyPart(place.points, place.frame, WIDTH) : null;
      setReadable(matrix !== null);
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
  const showAdvice = () => {
    advice.current!.focus({ preventScroll: true });
    advice.current!.scrollIntoView({ block: "nearest" });
  };
  return (
    <div className="the-20" data-testid="is-this-the-20">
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
          <Button onClick={() => onTwenty(drawn.current)}>20</Button>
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
