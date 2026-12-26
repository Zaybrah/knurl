import { Button } from "@knurl/ui";
import { useRef, useState, useSyncExternalStore } from "react";
import { clock } from "../tvCamera/measure";
import type { OnTv } from "../tvCamera/onTv";

/** Only with ?measure behind the address of the camera page: to find out what the video costs on this phone. */
export const wantsToMeasure = () => new URLSearchParams(location.search).has("measure");

/** At the top of the page, so it's always clear that something is being measured. */
/** `counts`: the camera counts darts now. Before that the first part would come out too low. */
export function MeasurePanel({ onTv, playing, counts }: { onTv: OnTv; playing: boolean; counts: boolean }) {
  const { available } = useSyncExternalStore(onTv.subscribe, onTv.current);
  const { now, result } = useSyncExternalStore(onTv.measuring.subscribe, onTv.measuring.current);
  const [copied, setCopied] = useState(false);
  const text = useRef<HTMLTextAreaElement>(null);
  if (!available)
    return <p className="measure">This server can't show the camera on the TV, so there is nothing to measure.</p>;
  const copy = () => {
    const done = () => setCopied(true);
    const byHand = () => text.current?.select();
    if (navigator.clipboard) navigator.clipboard.writeText(result!).then(done, byHand);
    else byHand();
  };
  const start = () => {
    setCopied(false);
    onTv.measuring.start(onTv.current().on);
  };
  return (
    <section className="measure stack" aria-label="Measure the camera" data-testid="measure">
      {now ? (
        <>
          <p>
            <b>
              Measuring, part {now.part} of {now.of}:{" "}
              {now.large ? "with a larger picture" : now.video ? "with video" : "without video"}.
            </b>{" "}
            <span data-testid="measure-left">{clock(now.leftMs)} left.</span>
          </p>
          <p className="muted">Leave the phone where it is, with this page open and the board in view.</p>
          <Button onClick={onTv.measuring.stop}>Stop measuring</Button>
        </>
      ) : result !== null ? (
        <>
          <p role="status">
            <b>Done.</b> Copy the result and send it. No addresses are in it.
          </p>
          <Button variant="primary" onClick={copy}>
            {copied ? "Copied" : "Copy the result"}
          </Button>
          <textarea ref={text} readOnly value={result} rows={8} aria-label="The result" />
          <Button disabled={!playing || !counts} onClick={start}>
            Measure again
          </Button>
        </>
      ) : (
        <>
          <p>
            <b>Measure the camera.</b> It takes 22 minutes and goes by itself: 5 without video, 10 with, 5 without, and
            2 with a larger picture of the camera.
          </p>
          <p className="muted">
            {!playing
              ? "Start a game first, and open the scoreboard on the screen you use."
              : counts
                ? "Open the scoreboard on the screen you use, and aim this phone at the board. You don't have to throw."
                : 'Wait until this page says "Counting darts".'}
          </p>
          <Button variant="primary" disabled={!playing || !counts} onClick={start}>
            Start measuring
          </Button>
        </>
      )}
    </section>
  );
}
