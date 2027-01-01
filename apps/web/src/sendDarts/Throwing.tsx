import { Banner, Button } from "@knurl/ui";
import { Check, Minus } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { framePlace, type FrameSize } from "../cameraPicture";
import { askCamera } from "../cameraSize";
import { NEEDS } from "../cameraTest";
import { HowItStands } from "../components/HowItStands";
import { useAfter } from "../counting";
import { SpotHints, type Spot } from "../spotHints";
import { cameraAllowed, useCameraStream } from "../useCameraStream";
import { useDetector } from "../useDetector";
import { useWakeLock } from "../useWakeLock";
import { Camera, type Eye } from "./camera";
import { ringIn, type RingIn } from "./photo";
import type { SendDarts } from "./session";
import { Sounds } from "./sounds";
import { Turns } from "./turns";

/** From here on the phone isn't close enough, but nearly. Below it the pictures can't be used for a test. */
const ALMOST = 400;
/** As the hints on the camera page do. */
const CLOSER_AFTER_MS = 2000;
const LARGE_ENOUGH_AFTER_MS = 1000;
const STEEP = "The phone sees the board at a steep angle. Move it more to the front.";
const CUT_OFF =
  "Aim the phone at the bull, until the whole board is in this picture. Still cut off? Move it back a little.";
const NOTHING_FOUND_MS = 12_000;
const STILL_DARTS_MS = 6000;
const TARGETS = [
  ["Three darts at the", "20"],
  ["Three darts at the", "19"],
  ["Three darts at the", "Bull"],
  ["Three darts at any", "Double"],
  ["Three darts", "Anywhere"],
] as const;
const SOUND = "knurl.sendDarts.sound";
const ON = "knurl.sendDarts.camera";

const kept = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const keep = (key: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Then it's only for this page.
  }
};
/** The browser closed the page while its camera was on. Asked once: this page begins anew. */
export function cameraWasOn(): boolean {
  const was = kept(ON) !== null;
  keep(ON, null);
  return was;
}

type Problem = "camera" | "model" | "storage" | null;

/** Where the phone stands, and then the turns: with one camera, so that nothing stops in between. */
export function Throwing({
  store,
  eye,
  throws,
  onStart,
  onDone,
  onStop,
}: {
  store: SendDarts;
  eye: Eye;
  /** Somebody pressed Start throwing. */
  throws: boolean;
  onStart: () => void;
  /** All turns are thrown, or somebody wants to stop. */
  onDone: () => void;
  /** The board isn't found from anywhere. */
  onStop: () => void;
}) {
  const session = store.get().session!;
  const [element, setElement] = useState<HTMLVideoElement | null>(null);
  /** The camera has the size that it will keep. */
  const [settled, setSettled] = useState<HTMLVideoElement | null>(null);
  const ready = element !== null && settled === element ? element : null;
  const [frame, setFrame] = useState<FrameSize | null>(null);
  const [ring, setRing] = useState<RingIn | null>(null);
  /** The detector itself only says that it is ready once it is sure of the 20, and nobody is asked that here. */
  const [looks, setLooks] = useState(false);
  /** The board is too small in the picture, for a while now. */
  const [closer, setCloser] = useState(false);
  const size = useRef<{ isSmall: boolean; since: number }>({ isSmall: false, since: -Infinity });
  const [hints] = useState(() => new SpotHints());
  const spot = useSyncExternalStore(hints.subscribe, hints.spot);
  const [sounds] = useState(() => new Sounds());
  const [sound, setSound] = useState(() => kept(SOUND) !== "off");
  const isOn = useRef(sound);
  const [full, setFull] = useState(false);
  const { video, error } = useCameraStream(true, setElement);
  const { status } = useDetector(eye.detector, ready, () => undefined);
  useWakeLock(true);

  // The largest picture that the camera gives, unless the browser closed the page with that.
  const { small } = session;
  useEffect(() => {
    if (!element) return;
    let live = true;
    const hasSize = () =>
      element.videoWidth > 0
        ? Promise.resolve()
        : new Promise<void>((done) => element.addEventListener("loadedmetadata", () => done(), { once: true }));
    const begin = () => {
      if (!live) return;
      setFrame({ width: element.videoWidth, height: element.videoHeight });
      setSettled(element);
    };
    const resized = () => setFrame({ width: element.videoWidth, height: element.videoHeight });
    element.addEventListener("resize", resized);
    void hasSize()
      .then(() => (small || !live ? undefined : askCamera(element, true).catch(() => undefined)))
      .then(begin);
    return () => {
      live = false;
      element.removeEventListener("resize", resized);
    };
  }, [element, small]);
  useEffect(() => {
    keep(ON, "on");
    const off = () => keep(ON, null);
    const back = () => document.visibilityState === "visible" && keep(ON, "on");
    window.addEventListener("pagehide", off);
    document.addEventListener("visibilitychange", back);
    return () => {
      off();
      window.removeEventListener("pagehide", off);
      document.removeEventListener("visibilitychange", back);
      sounds.close();
    };
  }, [sounds]);

  // Where the phone stands. During the turns the camera looks for darts.
  const lastFound = useRef(0);
  useEffect(() => {
    if (throws) return;
    return eye.watch((r) => {
      const now = performance.now();
      setLooks(true);
      if (r.boardFound) {
        lastFound.current = now;
        hints.seen(r.calibration, r.frame, now);
        const found = ringIn(r.calibration, r.frame);
        setRing(found);
        const isSmall = found !== null && found.short < NEEDS.turn;
        if (isSmall !== size.current.isSmall) size.current = { isSmall, since: now };
        if (now - size.current.since >= (isSmall ? CLOSER_AFTER_MS : LARGE_ENOUGH_AFTER_MS)) setCloser(isSmall);
      } else if (now - lastFound.current > 1500) setRing(null);
    });
  }, [throws, eye, hints]);

  const turnSound = (on: boolean) => {
    isOn.current = on;
    setSound(on);
    keep(SOUND, on ? null : "off");
  };
  const play = useCallback((of: "picture" | "turn" | "lost") => isOn.current && sounds.play(of), [sounds]);
  const problem: Problem =
    error || !cameraAllowed() ? "camera" : status === "error" ? "model" : full ? "storage" : null;
  if (problem)
    return (
      <Banner tone="bad">
        {problem === "camera"
          ? "The camera couldn't be opened. Allow it for this page, and load the page again."
          : problem === "model"
            ? "The camera model didn't start, so this phone can't see your darts. Load the page again. Still not? Your photos are useful by themselves."
            : "This phone can't keep more pictures. Make some room on it, and load the page again."}
      </Banner>
    );
  return (
    <>
      <div className={throws ? "send-camera is-away" : "send-camera"}>
        {!throws && (
          <>
            <h1 className="phone-title">
              {closer ? "Move the phone closer, from the same side" : "Put the phone where it can watch your board"}
            </h1>
            <p>
              {closer && small && "This phone needs a smaller picture. "}
              {closer
                ? "Until the board is as large as the circle. Then you can point out the darts exactly."
                : "As in a game: a bit to the side or below where your darts fly, with the whole board in the picture. Make sure that it can't fall."}
            </p>
            {closer && (
              <details className="training-about">
                <summary>How do I get that close?</summary>
                <p>
                  Close to the board the phone has to be higher, at about chest height. Use a tripod, or put something
                  firm there, such as a stepladder or a high cupboard, and lean the phone against something heavy. From
                  a chair or a low table it looks up too steeply.
                </p>
                <p>
                  Keep it out of the way of your darts. One that bounces back can still hit it, so use a case if you
                  have one.
                </p>
              </details>
            )}
          </>
        )}
        <div className="camera-picture send-view">
          <video ref={video} muted playsInline style={frame ? framePlace(frame) : undefined} />
          {frame && closer && (
            <span
              className="send-circle"
              style={{ width: `${(100 * NEEDS.turn) / Math.min(frame.width, frame.height)}%` }}
              aria-hidden="true"
            />
          )}
        </div>
      </div>
      {throws ? (
        ready && (
          <Turning
            {...{ store, eye, video: ready, play, onDone }}
            onCloser={() => void store.goTo("stand")}
            failed={() => setFull(true)}
          />
        )
      ) : (
        <Standing
          {...{ ring, closer, spot, sound, turnSound, onStop }}
          isStarting={!looks}
          hear={() => {
            sounds.allow();
            sounds.play("picture");
          }}
          onStart={() => {
            sounds.allow();
            onStart();
          }}
        />
      )}
    </>
  );
}

function standText(ring: RingIn | null, closer: boolean, spot: Spot): string {
  if (!ring) return "Aim at the bull, with the whole board in view.";
  if (spot["cut-off"] === "better") return CUT_OFF;
  if (closer) return ring.short >= ALMOST ? "Almost. A bit closer." : "";
  return spot.steep === "better" ? STEEP : "Good. Everything is in view.";
}

function Standing({
  ring,
  closer,
  spot,
  sound,
  turnSound,
  isStarting,
  hear,
  onStart,
  onStop,
}: {
  ring: RingIn | null;
  closer: boolean;
  spot: Spot;
  sound: boolean;
  turnSound: (on: boolean) => void;
  isStarting: boolean;
  hear: () => void;
  onStart: () => void;
  onStop: () => void;
}) {
  const late = useAfter(!ring && !isStarting ? "lost" : null, NOTHING_FOUND_MS);
  return (
    <>
      <HowItStands spot={spot} />
      <p role="status" data-testid="send-stand">
        {isStarting
          ? "Getting the camera ready. The first time this can take a minute."
          : standText(ring, closer, spot)}
      </p>
      {late && (
        <>
          <p>
            The camera doesn't find your board from here, so it can't take pictures of your darts yet. Move the phone a
            bit. Still not? Your four photos are sent, and they're useful by themselves.
          </p>
          <Button onClick={onStop}>Stop here</Button>
        </>
      )}
      <Button variant="primary" disabled={!ring} onClick={onStart}>
        Start throwing
      </Button>
      <section className="stack">
        <label className="training-check">
          <input type="checkbox" checked={sound} onChange={(e) => turnSound(e.target.checked)} />
          <b>A sound after each picture</b>
        </label>
        <Button variant="ghost" onClick={hear}>
          Play it once
        </Button>
        <p>
          One sound: there's a picture, throw on. No sound after a dart? Throw on too, you can point it out later. A low
          sound: the next turn.
        </p>
        <p>Nothing to hear now? Turn up the volume, and turn silent mode off.</p>
      </section>
    </>
  );
}

/** Nobody touches the phone here, and it's read from 2.4 metres. */
function Turning({
  store,
  eye,
  video,
  play,
  onDone,
  onCloser,
  failed,
}: {
  store: SendDarts;
  eye: Eye;
  video: HTMLVideoElement;
  /** The camera gives a smaller picture than at the start, and the board is too small in that. */
  onCloser: () => void;
  play: (of: "picture" | "turn" | "lost") => void;
  onDone: () => void;
  failed: () => void;
}) {
  const [turns, setTurns] = useState<Turns | null>(null);
  const [asks, setAsks] = useState(false);
  const { session } = useSyncExternalStore(store.subscribe, store.get);
  const done = useRef(onDone);
  const went = useRef(false);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    const began = Date.now();
    const shortSide = () => Math.min(video.videoWidth, video.videoHeight);
    const atFirst = shortSide();
    const camera = new Camera(video, {
      empty: (picture) => store.addEmpty(picture),
      ofTurn: (turn, picture, instead) => store.addOfTurn(turn, picture, instead),
      sound: play,
      over: (turn) => {
        const now = store.get().session;
        if (!now) return;
        void store.change({ turn: turn + 1 }).then(() => {
          if (went.current) return;
          const isSmaller = shortSide() < 0.9 * atFirst && (all.ring ?? Infinity) < NEEDS.turn;
          if (turn < now.turns && !isSmaller) return;
          went.current = true;
          if (turn >= now.turns) done.current();
          else onCloser();
        });
      },
      failed,
    });
    const now = store.get().session!;
    const all = new Turns(camera, now.turn, now.sent.includes("before") || store.ofTurn(0).length > 0);
    camera.start(all, eye);
    setTurns(all);
    return () => {
      void camera.stop();
      void store.took("throwing", Date.now() - began);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, eye, video, play]);
  if (!turns || !session) return null;
  const thrown = session.turn - 1;
  const stop = () => {
    // What is in the board now belongs to it, also without the darts coming out.
    if (turns.hasPictures) turns.end();
    went.current = true;
    onDone();
  };
  return (
    <>
      <Turn {...{ turns, turn: Math.min(session.turn, session.turns), of: session.turns }} />
      {asks ? (
        <section className="stack send-stop" aria-label="Stop throwing">
          <p>
            <b>
              {thrown + Number(turns.hasPictures) === 0
                ? "Stop throwing?"
                : `Stop throwing after ${thrown + Number(turns.hasPictures)} ${thrown + Number(turns.hasPictures) === 1 ? "turn" : "turns"}?`}
            </b>{" "}
            You can look at the pictures and send them.
          </p>
          <div className="ask-pictures__answers">
            <Button onClick={stop}>Look at them</Button>
            <Button onClick={() => setAsks(false)}>Throw on</Button>
          </div>
        </section>
      ) : (
        <div className="ask-pictures__answers send-turn__buttons">
          <Button onClick={() => turns.end()}>Next turn</Button>
          <Button onClick={() => setAsks(true)}>Stop</Button>
        </div>
      )}
      <p className="pill send-taking">
        <span className="dot" aria-hidden="true" /> Taking pictures
      </p>
    </>
  );
}

function Turn({ turns, turn, of }: { turns: Turns; turn: number; of: number }) {
  const state = useSyncExternalStore(turns.subscribe, turns.get);
  const [line, target] = TARGETS[(turn - 1) % TARGETS.length]!;
  const hasDarts = state.is === "waits" && state.darts;
  const late = useAfter(hasDarts ? "darts" : null, STILL_DARTS_MS);
  if (state.is === "lost")
    return (
      <div className="send-turn">
        <p>
          Turn {turn} of {of}
        </p>
        <h1 className="send-turn__lost" role="alert">
          Board not in view
        </h1>
      </div>
    );
  const isReady = state.is === "throws" && state.ready;
  return (
    <div className="send-turn">
      <p>
        Turn {turn} of {of}
      </p>
      {hasDarts ? (
        <>
          <h1 className="send-turn__lost">Take the darts out first</h1>
          {late && <Button onClick={() => turns.isEmpty()}>The board is empty</Button>}
        </>
      ) : (
        <>
          <p>{line}</p>
          <h1 className="send-turn__target" data-long={target.length > 4 || undefined} data-target={target}>
            {target}
          </h1>
          <span className={isReady ? "send-lamp is-ready" : "send-lamp"} role="status" data-testid="send-lamp">
            {isReady ? <Check aria-hidden="true" /> : <Minus aria-hidden="true" />}
            <span className="k-sr">{isReady ? "I have a picture, throw on" : "Wait a moment"}</span>
          </span>
          <p className="send-turn__out">After three darts, take them out</p>
        </>
      )}
    </div>
  );
}
