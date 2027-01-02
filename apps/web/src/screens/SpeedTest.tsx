import { Banner, Button } from "@knurl/ui";
import { useEffect, useRef, useState } from "react";
import { askedBuild, currentRuns } from "../onnxRuntime";
import {
  askedList,
  begin,
  busy,
  deviceNow,
  done,
  keep,
  kept,
  measure,
  megabytesFor,
  reportOf,
  resultText,
  resume,
  slowerAtEnd,
  stepName,
  type Device,
  type SpeedState,
} from "../speedTest";
import { useRuns } from "../useRuns";
import { useWakeLock } from "../useWakeLock";
import "./training.css";

/** The chip cools down a little, and the browser has let go of the page before this one. */
const BETWEEN_MS = 3000;
const ABOUT = {
  all: "This measures how long one look takes here, with three camera models: the one of now, and two larger ones.",
  b2: "This measures how long one look takes here, with two camera models: the one of now, and a newer one.",
  cores: "This measures how long one look takes on the processor, with one, two and four of its cores.",
};
/** So much slower at the end, and the device got warm. */
const WARM = 0.15;

/** /speed-test: for the owner of a server and whoever he asks. Nothing links to it, and nothing leaves the device. */
export default function SpeedTest() {
  const [device, setDevice] = useState<Device | null>(null);
  const [state, setState] = useState<SpeedState | null>(() => {
    const before = kept();
    const now = before && resume(before, Date.now());
    // What was measured at the other address stays until somebody starts here.
    return now && (now.isOn || now.device.list === askedList()) ? now : null;
  });
  const [says, setSays] = useState("Going on in a few seconds");
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const [isBlocked, setIsBlocked] = useState(false);
  // On the processor that makes no difference.
  const wasClosed = useRuns().why === "closed" && askedList() !== "cores";
  const report = useRef<HTMLPreElement>(null);
  const isLeaving = useRef(false);
  const isOn = state?.isOn ?? false;
  useWakeLock(isOn);

  const write = (next: SpeedState) => {
    keep(next);
    setState(next);
    return next;
  };
  /** One network in this page, and the next one in a new page. */
  const goOn = async (from: SpeedState) => {
    setSays("Downloading");
    let now: SpeedState;
    const { build } = from.device;
    try {
      // Opened again without the build in its address: all of one list is measured with the same one.
      if (build !== currentRuns().build && build !== askedBuild()) {
        keep({ ...from, at: Date.now(), isOn: true });
        location.replace(`?runtime=${build}${from.device.list ? `&${from.device.list}` : ""}`);
        return;
      }
      now = write(busy({ ...from, isOn: true }, Date.now()));
    } catch {
      setIsBlocked(true);
      return;
    }
    const result = await measure(now.steps[now.results.length]!, now.device, setSays);
    // Somebody stopped it, or loads the page again: that breaks a download off, and says nothing about the network.
    if (isLeaving.current || !kept()?.isOn) return;
    if (write(done(now, result, Date.now())).isOn) location.reload();
  };
  useEffect(() => {
    const leaves = () => (isLeaving.current = true);
    // An iPhone only has the second.
    for (const type of ["beforeunload", "pagehide"]) window.addEventListener(type, leaves);
    return () => {
      for (const type of ["beforeunload", "pagehide"]) window.removeEventListener(type, leaves);
    };
  }, []);
  useEffect(() => {
    void deviceNow().then(setDevice);
    if (state) keep(state);
    if (!state?.isOn) return;
    const timer = setTimeout(() => void goOn(state), BETWEEN_MS);
    return () => clearTimeout(timer);
    // Only how the page before this one left it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stop = () => {
    if (state) keep({ ...state, isOn: false, isBusy: false });
    // That ends all of it, also what the chip is doing.
    location.reload();
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(reportOf(state!));
      setCopied("yes");
    } catch {
      setCopied("no");
      // Only what is open can be selected.
      report.current!.closest("details")!.open = true;
      getSelection()?.selectAllChildren(report.current!);
    }
  };

  if (!device) return <main className="phone" aria-busy="true" />;
  const nth = state?.results.length ?? 0;
  const isLeft = state !== null && nth < state.steps.length;
  const slower = state && slowerAtEnd(state);
  const isDone = state !== null && !isLeft;
  const start = (
    <>
      {wasClosed && (
        <Banner tone="bad">
          <b>If you start now, the numbers are no good.</b> The browser closed the camera page here twice, so for 12
          hours Knurl doesn't use the graphics chip.{" "}
          <a href={`?runtime=jspi${device.list ? `&${device.list}` : ""}`}>Open this page with the graphics chip</a>,
          and start there.
        </Banner>
      )}
      <Button
        variant={state || wasClosed ? "secondary" : "primary"}
        onClick={() => {
          setCopied(null);
          void goOn(begin(device, Date.now()));
        }}
      >
        {state ? "Start again" : "Start"}
      </Button>
      {isBlocked && (
        <p role="alert">
          <b>It can't start.</b> This browser doesn't let Knurl save anything, and the times have to stay while the page
          loads itself again. Allow this site to save data in the browser's settings, and open this page again.
        </p>
      )}
    </>
  );
  return (
    <main className="phone training">
      <h1 className="phone-title">How fast is the camera model here?</h1>
      <div className="stack training-text">
        {isOn ? (
          <>
            <p role="status">
              <b>
                {nth + 1} of {state!.steps.length}: {stepName(state!, nth)}
              </b>
              <br />
              {says}
            </p>
            <p>Keep this page in view. It loads itself again after each model: that's how it should be.</p>
            <Button onClick={stop}>Stop</Button>
          </>
        ) : isDone ? (
          <p role="status">
            <b>Done.</b> Nothing was sent. Copy the numbers, and send them to whoever asked you.
          </p>
        ) : (
          <>
            <p>
              {device.list ? ABOUT[device.list] : ABOUT.all} You need no camera and no dartboard, and nothing is sent.
            </p>
            <Banner tone="info">
              <b>This page can close, and other pages with pictures can stop for a moment.</b> So close other pages
              first, and don't do this during a game.
            </Banner>
            <ul>
              <li>Use the browser that you play in.</li>
              <li>It downloads about {megabytesFor(device)} MB. Use Wi-Fi.</li>
              <li>
                Keep this page in view until it says Done. It loads itself again after each model, and goes on by
                itself. If it closes, open it again: it goes on with the next one.
              </li>
              <li>
                On a phone: turn Low Power Mode off, and let it cool down first if it's warm. On a laptop: plug in the
                charger.
              </li>
            </ul>
            {!device.half && device.list !== "cores" && !wasClosed && (
              <p>
                {device.webgpu
                  ? "This browser can't calculate in half precision here, so it only measures in full."
                  : "This browser doesn't use a graphics chip here. So it measures on the processor, and only in full."}
              </p>
            )}
            {isLeft && (
              <Button variant="primary" onClick={() => void goOn(state)}>
                Go on with {stepName(state, nth)}
              </Button>
            )}
            {start}
          </>
        )}
      </div>
      {state && (
        <section className="stack training-text" aria-label="What it measured">
          <h2>Time for one look</h2>
          <ul className="speed-test__times">
            {state.steps.map((_, i) => (
              <li key={i}>
                <b>{stepName(state, i)}</b>
                <span>{resultText(state.results[i])}</span>
              </li>
            ))}
          </ul>
          {!state.device.half && state.device.list !== "cores" && <p>Half precision isn't possible here.</p>}
          {slower !== null && slower > WARM && (
            <p>
              At the end the first one was {Math.round(100 * slower)}% slower, so the device got warm. The later times
              are too high.
            </p>
          )}
          {!isOn && (
            <>
              <Button variant={isDone ? "primary" : "secondary"} onClick={() => void copy()}>
                Copy the numbers
              </Button>
              <p role="status">
                {copied === "yes" && "Copied."}
                {copied === "no" &&
                  "This browser doesn't let the page copy. It's selected, so you can copy it yourself."}
              </p>
              <details className="training-about">
                <summary>What is copied</summary>
                <pre ref={report} className="speed-test__report">
                  {reportOf(state)}
                </pre>
              </details>
              {isDone && start}
            </>
          )}
        </section>
      )}
    </main>
  );
}
