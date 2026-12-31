import { Button } from "@knurl/ui";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { reportError } from "../errors";
import { SeenPlace } from "../seenPlace";
import type { BoardPlace, Twenty } from "../twenty";
import { PART_MM, twentyLines, twentyPart, wholeWidth } from "../twentyPicture";

/** Of the drawing itself: sharp at twice the width of a small phone. */
const WIDTH = 576;
const HEIGHT = (WIDTH * PART_MM.height) / PART_MM.width;
const DRAW_EVERY_MS = 100;

interface Asking {
  /** The numbers are in the picture. */
  readable: boolean;
  /** Nothing else on the page says that the camera isn't counting. */
  saysWhy: boolean;
  /** It can be another board than ours, so that comes first. Only during a game. */
  whose: boolean;
}

export const twentyQuestion = ({ readable, saysWhy, whose }: Asking): string => {
  if (whose)
    return `The camera lost your board and found one in another place. ${readable ? "Whose is this?" : "Aim the phone at your own board."}`;
  return `${saysWhy ? "The camera isn't counting yet. " : ""}${
    readable
      ? "Which number is between the blue lines?"
      : "The numbers aren't in the picture: move the phone back a little."
  }`;
};

/**
 * No check overrules somebody who read another number, and the page can't always see that the phone was moved. So the
 * question can stay, and people have to know that they can answer it again. Without the picture there is nothing to press.
 */
export const twentyAdvice = (readable: boolean): ReactNode => (
  <>
    Another number, or none to read? Put the phone straight, with the real 20 at the top of the picture.{" "}
    {readable && (
      <>
        <b>Then read the number between the blue lines again. Is it 20 now? Press 20.</b>{" "}
      </>
    )}
    Does the phone have to stay on its side? Then turn off the rotation lock.
  </>
);

const TWENTY = {
  picture: "The part of the board that the camera takes for the 20",
  right: "20",
  other: "Another number",
  advice: twentyAdvice,
};
const WHOSE = {
  picture: "The camera's picture, with the board that it found in the middle",
  right: "Ours",
  other: "Another board",
  advice: () =>
    "Another board? Someone may be in front of yours. The camera goes on by itself when it sees your board in its old place. Was the phone moved? Aim it at your board and answer again.",
};

/**
 * Asks which number the camera takes for the 20, with that part of its picture large enough to read. An open question
 * with two equal answers: people press a "Yes" without looking. The advice comes after it, because the phone is often
 * straight already. In the same way it asks whose board this is, when it can be another one. Every board has a 20, so then
 * it shows the whole width of the picture.
 */
export function IsThisThe20({
  twenty,
  video,
  question,
  saysWhy,
  whose,
  away,
  onRight,
}: Omit<Asking, "readable"> & {
  twenty: Twenty;
  video: RefObject<HTMLVideoElement | null>;
  /** For the page, to bring the question into view. */
  question: RefObject<HTMLParagraphElement | null>;
  /** The board isn't in view, because someone moves the phone: only the advice shows, and stays where it is. */
  away: boolean;
  /** Someone read a 20, or says that it is our board: what they saw then. */
  onRight: (place: BoardPlace) => void;
}) {
  const [seen] = useState(() => new SeenPlace());
  const canvas = useRef<HTMLCanvasElement>(null);
  const advice = useRef<HTMLParagraphElement>(null);
  const [readable, setReadable] = useState(true);
  /** On the whole width of the picture, where the board can be anywhere. */
  const [view, setView] = useState("");
  const [lines, setLines] = useState("");
  useEffect(() => {
    const draw = () => {
      const to = canvas.current;
      // The question just went from the page, and the timer stops a moment later.
      if (!to) return;
      const at = performance.now();
      if (!twenty.current().sees) return seen.shows(null, at);
      const [from, place] = [video.current, twenty.place()];
      const part = from?.videoWidth && place ? twentyPart(place.points, place.frame, WIDTH) : null;
      setReadable(part !== null);
      // In closed settings nobody sees it.
      if (!part || to.offsetParent === null) return seen.shows(null, at);
      const whole = whose ? wholeWidth(place!.points, place!.frame, WIDTH)! : null;
      setView(whole?.view ?? "");
      setLines(whole?.lines ?? "");
      const context = to.getContext("2d")!;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, to.width, to.height);
      context.setTransform(...(whole?.matrix ?? part));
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
  }, [twenty, video, seen, whose]);
  // A press that was meant for one question is no answer to the other.
  useEffect(() => seen.shows(null, performance.now()), [seen, whose]);
  const pressed = () => {
    const place = seen.read(performance.now());
    if (place) onRight(place);
  };
  const showAdvice = () => {
    // Nothing that a model finds in this place changes what somebody read.
    if (!whose) twenty.isAnother(seen.read(performance.now()) ?? twenty.place());
    advice.current!.focus({ preventScroll: true });
    advice.current!.scrollIntoView({ block: "nearest" });
  };
  const text = whose ? WHOSE : TWENTY;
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
        {twentyQuestion({ readable, saysWhy, whose })}
      </p>
      <div className="the-20__ask" hidden={!readable}>
        <div className="the-20__part" role="img" aria-label={text.picture}>
          <canvas ref={canvas} width={WIDTH} height={HEIGHT} />
          <svg viewBox={view || `0 0 ${PART_MM.width} ${PART_MM.height}`} aria-hidden="true">
            <path className="camera-lines__edge is-twenty" d={lines || twentyLines} />
            <path className="camera-lines__line is-twenty" d={lines || twentyLines} />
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
          <Button onClick={pressed}>{text.right}</Button>
          <Button onClick={showAdvice}>{text.other}</Button>
        </div>
      </div>
      <p ref={advice} tabIndex={-1} data-testid="the-20-advice">
        {text.advice(readable)}
      </p>
    </div>
  );
}
