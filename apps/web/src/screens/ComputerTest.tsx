import { Banner, Button } from "@knurl/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoom } from "../api";
import { openGameCamera } from "../backCamera";
import { QrCode } from "../components/JoinQr";
import { waitInWords } from "../computerTest/chipWait";
import { lookForPhone, type ComputerState } from "../computerTest/computer";
import { CONNECTION, PLACES, reportOf, silenceInWords, timesInWords, type Numbers } from "../computerTest/numbers";
import { sendStills, type PhoneState } from "../computerTest/phone";
import { deviceNow, type Device } from "../speedTest";
import { cameraAllowed, useCameraStream } from "../useCameraStream";
import { useWakeLock } from "../useWakeLock";
import "./training.css";

/** Behind the #, so it never goes to the server. With "pc" it's the computer's own page, which can be loaded again. */
function placeNow(): { room: string; key: string; isPc: boolean } | null {
  const [, pc, room, key] = /^#(pc\.)?([A-Z0-9]{4,12})\.([a-f0-9]{16})$/.exec(location.hash) ?? [];
  return room && key ? { room, key, isPc: pc !== undefined } : null;
}
const newKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * /computer-test: how fast a computer can look at the camera pictures of a phone on the same network. For the owner of a
 * server and whoever he asks. Nothing links to it, and nothing is saved.
 */
export default function ComputerTest() {
  const [place, setPlace] = useState(placeNow);
  useEffect(() => {
    const changes = () => setPlace(placeNow());
    window.addEventListener("hashchange", changes);
    return () => window.removeEventListener("hashchange", changes);
  }, []);
  if (!place) return <Begin started={setPlace} />;
  const { room, key, isPc } = place;
  return isPc ? <Computer key={room} room={room} code={key} /> : <Phone key={room} room={room} code={key} />;
}

function Begin({ started }: { started: (place: ReturnType<typeof placeNow>) => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const start = async () => {
    setIsBusy(true);
    setProblem(null);
    try {
      history.replaceState(null, "", `#pc.${await createRoom()}.${newKey()}`);
      started(placeNow());
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
      setIsBusy(false);
    }
  };
  return (
    <main className="phone training">
      <h1 className="phone-title">How fast can a computer look at a phone's pictures?</h1>
      <div className="stack training-text">
        <p>
          A phone sends pictures of its camera to this computer, and the camera model looks at them here. You see how
          long that takes. It isn't part of a game, and nothing is saved.
        </p>
        <p>
          <b>Open this page on the computer.</b> You need a phone on the same home network (the computer may be on a
          cable), and a dartboard. A photo of one also works, on paper or on another screen.
        </p>
        <Button variant="primary" disabled={isBusy} onClick={() => void start()}>
          Start on this computer
        </Button>
        {problem && <Banner tone="bad">{problem}</Banner>}
      </div>
    </main>
  );
}

const NO_ROOM = "This code doesn't work any more.";
const IS_OFF =
  "This server doesn't help a phone and a screen to find each other. Its owner turned that off with CAMERA_ON_TV=false.";

function Computer({ room, code }: { room: string; code: string }) {
  const [state, setState] = useState<ComputerState | null>(null);
  useWakeLock(true);
  useEffect(() => lookForPhone({ room, key: code }, setState).stop, [room, code]);
  const url = `${location.origin}/computer-test#${room}.${code}`;
  const again = () => {
    location.hash = "";
  };
  return (
    <main className="phone training">
      <h1 className="phone-title">This computer looks at the phone's pictures</h1>
      <div className="stack training-text">
        {state?.noRoom && (
          <Banner tone="bad">
            {NO_ROOM} <Button onClick={again}>Start again</Button>
          </Banner>
        )}
        {state?.isOff && <Banner tone="bad">{IS_OFF}</Banner>}
        <p role="status">
          <b>
            {state?.model === "failed"
              ? "The camera model doesn't start here."
              : state?.model !== "ready"
                ? "Loading the camera model"
                : state.phone === "connected"
                  ? "The phone is connected."
                  : state.phone === "gone"
                    ? "The phone is gone. It connects again by itself when it's still sending."
                    : "Ready. Scan the code with the phone."}
          </b>
        </p>
        {state?.model === "failed" && <p>{state.why}</p>}
        {state?.wait && <p>{waitInWords(state.wait).replace("The browser there", "This browser")}</p>}
        {state && state.looks > 0 && <p>{state.looks} pictures looked at. They aren't shown or saved here.</p>}
        {state?.phone !== "connected" && !state?.noRoom && (
          <QrCode url={url} label="QR code for the phone" className="training-link__qr" />
        )}
        <h2>What to try</h2>
        <ol className="computer-test__steps">
          <li>Leave this page in view for half a minute.</li>
          <li>
            Put another tab in front of it for a minute, with a video or music in it. Then come back to this page.
          </li>
          <li>
            Let the computer sleep for half a minute, and wake it. On a laptop you can close the lid. Wait until the
            phone says that the computer looks at the pictures again.
          </li>
          <li>On the phone, press Stop. Copy the numbers there, and send them to whoever asked you.</li>
        </ol>
      </div>
    </main>
  );
}

const SAYS: Record<PhoneState["says"], string> = {
  "looking-for": "Looking for the computer",
  connecting: "Connecting to the computer",
  unreachable: "This phone and the computer can't reach each other.",
  starts: "Connected. The computer still loads the camera model",
  on: "The computer looks at the pictures.",
  silent: "The computer gives no answer now.",
  "no-room": NO_ROOM,
  "wrong-code": "This code isn't right. Scan the code on the computer again.",
  off: IS_OFF,
  failed: "The computer can't look at the pictures. Load the page there again.",
};

function Phone({ room, code }: { room: string; code: string }) {
  const [isOn, setIsOn] = useState(false);
  const [state, setState] = useState<PhoneState | null>(null);
  const [device, setDevice] = useState<Device | null>(null);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const [numbers, setNumbers] = useState<Numbers | null>(null);
  const sending = useRef<ReturnType<typeof sendStills> | null>(null);
  const report = useRef<HTMLPreElement>(null);
  useWakeLock(isOn);
  useEffect(() => void deviceNow().then(setDevice), []);
  const onVideo = useCallback(
    (video: HTMLVideoElement | null) => {
      sending.current?.stop();
      sending.current = video && sendStills(video, { room, key: code }, setState);
      if (sending.current) setNumbers(sending.current.numbers);
    },
    [room, code],
  );
  const { video, error } = useCameraStream(isOn, onVideo, openGameCamera);

  const ends = {
    phone: device,
    computer: state?.computer ?? null,
    connection: state?.connection ?? "none",
  } as const;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report.current!.textContent);
      setCopied("yes");
    } catch {
      setCopied("no");
      report.current!.closest("details")!.open = true;
      getSelection()?.selectAllChildren(report.current!);
    }
  };
  const hasNumbers =
    numbers !== null && (PLACES.some(({ away }) => numbers.times(away)) || state?.says === "unreachable");
  return (
    <main className="phone training">
      <h1 className="phone-title">How fast can a computer look at this phone's pictures?</h1>
      <div className="stack training-text">
        {!isOn && (
          <>
            <Banner tone="info">
              <b>This sends what the camera sees to the computer with the code.</b> People in view are in the pictures
              too.
            </Banner>
            <ul>
              <li>
                Lean the phone against something, aimed at the dartboard or the photo. Keep this page in view until
                you're done.
              </li>
              <li>It sends still pictures, several a second, from when you press the button until you press Stop.</li>
              <li>They go straight to that computer over your own network. They never go to the Knurl server.</li>
              <li>Nothing is saved, on the phone or on the computer.</li>
            </ul>
            {cameraAllowed() ? (
              <Button
                variant={numbers ? "secondary" : "primary"}
                onClick={() => {
                  setCopied(null);
                  setState(null);
                  setIsOn(true);
                }}
              >
                {numbers ? "Send pictures again" : "Open the camera and send pictures"}
              </Button>
            ) : (
              <Banner tone="bad">A browser only gives the camera to a page with https.</Banner>
            )}
          </>
        )}
        {isOn && (
          <p role="status">
            <b>{error ? "The camera doesn't open." : SAYS[state?.says ?? "looking-for"]}</b>
            {state?.says === "on" &&
              (state.board
                ? ` It sees a board with ${state.darts} ${state.darts === 1 ? "dart" : "darts"}.`
                : " It sees no board.")}
          </p>
        )}
        {isOn && error && <p>{error}</p>}
        {state?.says === "failed" && <p>{state.why}</p>}
        {isOn && state?.says === "unreachable" && (
          <p>
            No picture was sent, and Knurl doesn't send them another way. Put both on the same Wi-Fi. Guest Wi-Fi, a VPN
            or a firewall can keep them apart. It goes on trying.
          </p>
        )}
        {isOn && state?.says === "on" && !state.board && (
          <p>
            Aim at a dartboard, or at a photo of one, on paper or on another screen. Without a board a look can take up
            to twice as long.
          </p>
        )}
        <video ref={video} playsInline muted className="camera-test__video" hidden={!isOn} />
        {isOn && <Button onClick={() => setIsOn(false)}>Stop</Button>}
      </div>
      {numbers && hasNumbers && (
        <section className="stack training-text" aria-label="What it measured">
          <h2>Time for one look</h2>
          <p>Connection: {CONNECTION[ends.connection]}.</p>
          {ends.computer?.wait && <p>{waitInWords(ends.computer.wait)}</p>}
          <ul className="speed-test__times">
            {PLACES.map(({ away, name }) => (
              <li key={name}>
                <b>{name}</b>
                {timesInWords(numbers.times(away)).map((line) => (
                  <span key={line.slice(0, 6)}>{line}</span>
                ))}
              </li>
            ))}
            {numbers.silences.map((s) => (
              <li key={s.at}>
                <b>No answer at {new Date(s.at).toLocaleTimeString()}</b>
                <span>{silenceInWords(s)}</span>
              </li>
            ))}
          </ul>
          {numbers.silences.length > 0 && (
            <p>The time without an answer also has the time in which the two find each other again.</p>
          )}
          {!isOn && <p>Copy the numbers, and send them to whoever asked you.</p>}
          <Button variant={isOn ? "secondary" : "primary"} onClick={() => void copy()}>
            Copy the numbers
          </Button>
          <p role="status">
            {copied === "yes" && "Copied."}
            {copied === "no" && "This browser doesn't let the page copy. It's selected, so you can copy it yourself."}
          </p>
          <details className="training-about">
            <summary>What is copied</summary>
            <pre ref={report} className="speed-test__report">
              {reportOf(numbers, ends, state?.now ?? 0)}
            </pre>
          </details>
        </section>
      )}
    </main>
  );
}
