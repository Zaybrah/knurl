import { Banner, Button } from "@knurl/ui";
import { Check, Minus } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { aboutCamera, isAskedLarge, openBackCamera } from "../backCamera";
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
import { Distance, type Closer } from "./closer";
import { ringIn, type RingIn } from "./photo";
import type { SendDarts } from "./session";
import { Sounds } from "./sounds";
import { STOPPED_MS, Turns, type Broke } from "./turns";

/** A press that was meant for Start throwing doesn't start anyway. */
const NOT_YET_MS = 700;
const STEEP = "The phone sees the board at a steep angle. Move it more to the front.";
const CUT_OFF =
  "Aim the phone at the bull, until the whole board is in this picture. Still cut off? Move it back a little.";
const NOTHING_FOUND_MS = 12_000;
const STILL_DARTS_MS = 6000;
/** So long without a picture, and whoever stands at the line has to hear that it waits. */
const WAITS_MS = 3000;
/** So long after somebody said that the board is empty, and before something must be wrong. */
const MOMENT_MS = { long: 3000, wrong: 15_000 };
const TARGETS = [
  ["Aim at the", "20", "It's fine if you miss"],
  ["Aim at the", "19", "It's fine if you miss"],
  ["Aim at the", "Bull", "It's fine if you miss"],
  ["Aim at any", "Double", "It's fine if you miss"],
  ["Throw", "Anywhere", "Any spot is fine"],
] as const;
const USEFUL = " The photos that you sent are useful by themselves.";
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

interface Throws {
  store: SendDarts;
  eye: Eye;
  /** Somebody pressed Start throwing. */
  throws: boolean;
  onStart: () => void;
  /** All turns are thrown, or somebody wants to stop. */
  onDone: () => void;
  /** The board isn't found from anywhere. */
  onStop: () => void;
}

/** Where the phone stands, and then the turns: with one camera, so that nothing stops in between. */
export function Throwing(props: Throws) {
  /** How often somebody started the camera again. That takes a new video too. */
  const [times, setTimes] = useState(0);
  return (
    <WithCamera
      key={times}
      {...props}
      onAnew={() => setTimes((n) => n + 1)}
      onAgain={(broke) => void props.store.change({ doubts: broke ?? "again" }).then(() => setTimes((n) => n + 1))}
    />
  );
}

function WithCamera({
  store,
  eye,
  throws,
  onStart,
  onDone,
  onStop,
  onAgain,
  onAnew,
}: Throws & {
  onAgain: (broke: Broke) => void;
  /** The same before anybody threw. */
  onAnew: () => void;
}) {
  const session = store.get().session!;
  const { small } = session;
  const [element, setElement] = useState<HTMLVideoElement | null>(null);
  /** The camera has the size that it will keep. */
  const [settled, setSettled] = useState<HTMLVideoElement | null>(null);
  const ready = element !== null && settled === element ? element : null;
  const [frame, setFrame] = useState<FrameSize | null>(null);
  const [ring, setRing] = useState<RingIn | null>(null);
  /** The detector itself only says that it is ready once it is sure of the 20, and nobody is asked that here. */
  const [looks, setLooks] = useState(false);
  const [distance] = useState(() => new Distance());
  const [closer, setCloser] = useState<Closer | null>(null);
  /** It was in view for long enough to know how close the phone is. */
  const [isKnown, setKnown] = useState(false);
  /** It gives nothing any more. Before that it can have looked as good as it could. */
  const [isStopped, setStopped] = useState(false);
  const [hints] = useState(() => new SpotHints());
  const seenSpot = useSyncExternalStore(hints.subscribe, hints.spot);
  // Here the board has to be large in pixels, however small a part of a 4K picture that is.
  const asksCloser = closer !== null && closer !== "fine";
  const isFar = closer === "third" || closer === "half";
  const spot: Spot = { ...seenSpot, far: asksCloser ? "better" : closer && ring ? "good" : "unknown" };
  const hasPhotos = [...session.sent, ...store.get().pictures.map((p) => p.place)].some((p) => p?.startsWith("photo-"));
  const [sounds] = useState(() => new Sounds());
  const [sound, setSound] = useState(() => kept(SOUND) !== "off");
  const isOn = useRef(sound);
  const [full, setFull] = useState(false);
  const [open] = useState(() => (signal: AbortSignal) => openBackCamera(small === true, signal));
  const { video, error } = useCameraStream(true, setElement, open);
  const { status } = useDetector(eye.detector, ready, () => undefined);
  useWakeLock(true);

  // The largest picture that the camera gives, unless the browser closed the page with that.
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
      void store.usedCamera(() => aboutCamera(element));
    };
    const resized = () => setFrame({ width: element.videoWidth, height: element.videoHeight });
    element.addEventListener("resize", resized);
    void hasSize()
      .then(() =>
        small || !live || isAskedLarge(element) ? undefined : askCamera(element, true).catch(() => undefined),
      )
      .then(begin);
    return () => {
      live = false;
      element.removeEventListener("resize", resized);
    };
  }, [store, element, small]);
  useEffect(() => {
    keep(ON, "on");
    const off = () => keep(ON, null);
    // One that isn't in view is closed by the browser for other reasons too. That says nothing about its camera.
    const back = () => keep(ON, document.visibilityState === "visible" ? "on" : null);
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
    let lookedAt: number | null = null;
    const follow = () => {
      setCloser(distance.is);
      setKnown(distance.isKnown);
    };
    const unwatch = eye.watch((r) => {
      const now = performance.now();
      lookedAt = now;
      setLooks(true);
      setStopped(false);
      if (r.boardFound) {
        lastFound.current = now;
        hints.seen(r.calibration, r.frame, now);
        const found = ringIn(r.calibration, r.frame);
        setRing(found);
        if (found) distance.seen(found.short, now);
      } else if (now - lastFound.current > 1500) {
        setRing(null);
        distance.lost();
      }
      follow();
    });
    const timer = setInterval(() => {
      if (lookedAt === null || document.visibilityState !== "visible" || performance.now() - lookedAt < STOPPED_MS)
        return;
      setStopped(true);
      setRing(null);
      hints.restart();
      distance.lost();
      follow();
    }, 1000);
    // While the page was away nothing looked either.
    const back = () => (lookedAt = lookedAt === null ? null : performance.now());
    document.addEventListener("visibilitychange", back);
    return () => {
      unwatch();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", back);
    };
  }, [throws, eye, hints, distance]);

  const turnSound = (on: boolean) => {
    isOn.current = on;
    setSound(on);
    keep(SOUND, on ? null : "off");
  };
  const play = useCallback((of: "picture" | "turn" | "lost") => isOn.current && sounds.play(of), [sounds]);
  // One look that fails is no matter: the detector goes on by itself, with this same video. So that one stays on the page.
  const noModel = useAfter(status === "error" && !throws ? "error" : null, looks ? STOPPED_MS : 0);
  if (error || full || !cameraAllowed())
    return (
      <Banner tone="bad">
        {full
          ? "This phone can't keep more pictures. Make some room on it, and load the page again."
          : "The camera couldn't be opened. Allow it for this page, and load the page again."}
      </Banner>
    );
  return (
    <>
      {noModel && (
        <Banner tone="bad">
          The camera model didn't start, so this phone can't see your darts. Load the page again.
          {hasPhotos && ` Still not?${USEFUL}`}
        </Banner>
      )}
      <div className={throws || noModel ? "send-camera is-away" : "send-camera"}>
        {!throws && (
          <>
            <h1 className="phone-title">
              {isFar
                ? "Move the phone closer, from the same side"
                : asksCloser
                  ? "Move the phone a bit closer, from the same side"
                  : "Put the phone where it can watch your board"}
            </h1>
            <p>
              {asksCloser && small && "This phone needs a smaller picture. "}
              {isFar ? (
                <>
                  <b>
                    {closer === "half"
                      ? "Put it at about half the distance it has now, until the board is as large as the circle."
                      : "Put it about a third closer, until the board is as large as the circle."}
                  </b>{" "}
                  So close to the board it has to stand higher, at about chest height.
                </>
              ) : asksCloser ? (
                "Until the board is as large as the circle. Then we see your darts more exactly. From here it works too."
              ) : (
                "As in a game: a bit to the side or below where your darts fly, with the whole board in the picture. Make sure that it can't fall."
              )}
            </p>
            {isFar && (
              <details className="training-about">
                <summary>How do I get that close?</summary>
                <p>
                  Use a tripod at about chest height, or put something firm there, such as a stepladder or a high
                  cupboard, and lean the phone against something heavy. From a chair or a low table it looks up too
                  steeply.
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
          {frame && asksCloser && (
            <span
              className="send-circle"
              style={{ width: `${(100 * NEEDS.turn) / Math.min(frame.width, frame.height)}%` }}
              aria-hidden="true"
            />
          )}
        </div>
      </div>
      {throws ? (
        ready ? (
          <Turning
            {...{ store, eye, video: ready, play, onDone }}
            onCloser={(doubts) => void store.change({ step: "stand", doubts })}
            onAgain={onAgain}
            failed={() => setFull(true)}
          />
        ) : noModel ? null : (
          <>
            <div className="send-turn">
              <div role="status">
                <h1 className="send-turn__moment">One moment</h1>
              </div>
              <p>Getting the camera ready.</p>
            </div>
            <div className="send-turn__buttons">
              <Button onClick={onDone}>Stop</Button>
            </div>
          </>
        )
      ) : noModel ? null : (
        <Standing
          {...{ ring, closer, isKnown, spot, sound, turnSound, onStop, hasPhotos }}
          isStarting={!looks}
          onAnew={isStopped ? onAnew : null}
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

function standText(ring: RingIn | null, closer: Closer | null, spot: Spot): string {
  if (!ring) return "Aim at the bull, with the whole board in view.";
  if (spot["cut-off"] === "better") return CUT_OFF;
  if (closer === "bit") return "Almost. A bit closer.";
  if (closer === "third" || closer === "half") return "Still too far away.";
  if (spot.steep === "better") return STEEP;
  return (["cut-off", "far", "steep"] as const).every((point) => spot[point] === "good")
    ? "Good. Everything is in view."
    : "";
}

function Standing({
  ring,
  closer,
  isKnown,
  spot,
  hasPhotos,
  sound,
  turnSound,
  isStarting,
  hear,
  onStart,
  onStop,
  onAnew,
}: {
  ring: RingIn | null;
  closer: Closer | null;
  isKnown: boolean;
  spot: Spot;
  hasPhotos: boolean;
  sound: boolean;
  turnSound: (on: boolean) => void;
  isStarting: boolean;
  hear: () => void;
  onStart: () => void;
  onStop: () => void;
  /** Starts the camera again. Null while it gives pictures. */
  onAnew: (() => void) | null;
}) {
  const late = useAfter(!ring && !isStarting && !onAnew ? "lost" : null, NOTHING_FOUND_MS);
  const isFar = closer === "third" || closer === "half";
  const mayAnyway = useAfter(isFar && isKnown ? "far" : null, NOT_YET_MS);
  return (
    <>
      <HowItStands spot={spot} />
      <p role="status" data-testid="send-stand">
        {isStarting
          ? "Getting the camera ready. The first time this can take a minute."
          : onAnew
            ? "The camera stopped."
            : standText(ring, closer, spot)}
      </p>
      {onAnew && <Button onClick={onAnew}>Start the camera again</Button>}
      {late && (
        <>
          <p>
            The camera doesn't find your board from here, so it can't take pictures of your darts yet. Move the phone a
            bit.{hasPhotos && ` Still not?${USEFUL}`}
          </p>
          <Button onClick={onStop}>Stop here</Button>
        </>
      )}
      <p>
        Throw your darts as you always do, and don't push them in by hand. The camera has to learn what thrown darts
        look like.
      </p>
      {isFar && (
        <p>
          <b>From here we can't see exactly enough where many of your darts are.</b> In our first try, that was 1 in 3.
          Can't it stand closer? Then start anyway: the other darts still help.
        </p>
      )}
      <Button
        variant={isFar ? "secondary" : "primary"}
        disabled={!ring || !isKnown}
        onClick={() => (!isFar || mayAnyway) && onStart()}
      >
        {isFar ? "Start anyway" : "Start throwing"}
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
          One sound: there's a picture, throw on. No sound after a dart? Throw on too: it's in the last picture. A low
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
  onAgain,
  failed,
}: {
  store: SendDarts;
  eye: Eye;
  video: HTMLVideoElement;
  /** The camera gives a smaller picture than at the start, and the board is too small in that. */
  onCloser: (doubts: Broke) => void;
  /** The camera stopped, and somebody starts it again. */
  onAgain: (broke: Broke) => void;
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
      empty: (turn, picture) => store.addEmpty(turn, picture),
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
          const doubts = all.state.is === "waits" && all.state.doubts ? (all.broke ?? "next") : null;
          if (turn < now.turns) return onCloser(doubts);
          void store.change({ doubts });
          done.current();
        });
      },
      failed,
    });
    const now = store.get().session!;
    const all = new Turns(camera, now.turn, now.doubts ? performance.now() : null, now.doubts ?? null);
    camera.start(all, eye);
    setTurns(all);
    return () => {
      void store.saved(camera.stop());
      void store.took("throwing", Date.now() - began);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, eye, video, play]);
  if (!turns || !session) return null;
  // The last picture of the turn that is going on can still be on its way to the phone's storage.
  const thrown = new Set([...store.turnsHere(), ...(turns.hasPictures ? [turns.turn] : [])]).size;
  const stop = () => {
    // Somebody can throw on later, perhaps with these darts still in the board.
    if (turns.isUnsure) void store.change({ doubts: "next" });
    // What is in the board now belongs to it, also without the darts coming out.
    if (turns.hasPictures) turns.next();
    went.current = true;
    onDone();
  };
  return (
    <>
      <Turn
        onAgain={() => onAgain(turns.broke)}
        {...{ turns, turn: Math.min(session.turn, session.turns), of: session.turns }}
      />
      {asks ? (
        <section className="stack send-stop" aria-label="Stop throwing">
          <p>
            <b>
              {thrown === 0 ? "Stop throwing?" : `Stop throwing after ${thrown} ${thrown === 1 ? "turn" : "turns"}?`}
            </b>{" "}
            You can look at the pictures and send them.
          </p>
          <div className="ask-pictures__answers">
            <Button onClick={stop}>Look at them</Button>
            <Button onClick={() => setAsks(false)}>Throw on</Button>
          </div>
        </section>
      ) : (
        <Buttons turns={turns} onStop={() => setAsks(true)} />
      )}
    </>
  );
}

/** While there can be darts in the board, or no camera, there is no turn to go on from. */
function Buttons({ turns, onStop }: { turns: Turns; onStop: () => void }) {
  const state = useSyncExternalStore(turns.subscribe, turns.get);
  const isHeld = state.is === "stopped" || (state.is === "waits" && (state.darts || state.doubts || state.said));
  return (
    <div className={isHeld ? "send-turn__buttons" : "ask-pictures__answers send-turn__buttons"}>
      {!isHeld && (
        <Button disabled={state.is === "waits"} onClick={() => turns.next()}>
          Next turn
        </Button>
      )}
      <Button onClick={onStop}>Stop</Button>
    </div>
  );
}

function Turn({ turns, turn, of, onAgain }: { turns: Turns; turn: number; of: number; onAgain: () => void }) {
  const state = useSyncExternalStore(turns.subscribe, turns.get);
  const [line, target, miss] = TARGETS[(turn - 1) % TARGETS.length]!;
  const late = useAfter(state.is === "waits" && state.darts ? "darts" : null, STILL_DARTS_MS);
  const moment = state.is === "waits" && state.said ? "moment" : null;
  const [isLong, isWrong] = [useAfter(moment, MOMENT_MS.long), useAfter(moment, MOMENT_MS.wrong)];
  const isReady = state.is === "throws" && state.ready;
  const isHeld = state.is === "waits" && (state.darts || state.doubts || state.said);
  const waitsLong = useAfter(
    !isReady && !isHeld && (state.is === "waits" || state.is === "throws") ? "empty" : null,
    WAITS_MS,
  );
  const top = (
    <div className="send-turn__top">
      <p>
        Turn {turn} of {of}
      </p>
      <p className="pill">
        <span className="dot" aria-hidden="true" /> Taking pictures
      </p>
    </div>
  );
  if (state.is === "lost")
    return (
      <div className="send-turn">
        {top}
        <div role="alert">
          <h1 className="send-turn__lost">Board not in view</h1>
        </div>
      </div>
    );
  if (state.is === "stopped")
    return (
      <div className="send-turn">
        <div role="alert">
          <h1 className="send-turn__out-first">The camera stopped</h1>
        </div>
        <p>The pictures so far are kept.</p>
        <Button onClick={onAgain}>Start the camera again</Button>
      </div>
    );
  if (moment)
    return (
      <div className="send-turn">
        {top}
        <div role="status">
          <h1 className="send-turn__moment">One moment</h1>
        </div>
        <p role="status">
          {isWrong
            ? "Something still moves. Does the phone stand firmly, and is nobody in front of the board?"
            : isLong
              ? `Waiting until nothing moves in the picture. You can walk back: turn ${turn} begins by itself.`
              : `Then turn ${turn} begins.`}
        </p>
      </div>
    );
  if (state.is === "waits" && (state.darts || state.doubts))
    return (
      <div className="send-turn">
        {top}
        <div role="status">
          <h1 className="send-turn__out-first">Take the darts out first</h1>
        </div>
        {state.broke && (
          <p>
            {state.broke === "kept"
              ? `The pictures of turn ${turn - 1} are kept. Then turn ${turn} begins.`
              : `Then turn ${turn} begins${state.broke === "again" ? " again" : ""}.`}
          </p>
        )}
        {(state.doubts || late) && <Button onClick={() => turns.isEmpty()}>The board is empty</Button>}
      </div>
    );
  return (
    <div className="send-turn">
      {top}
      <p className="send-turn__line">{line}</p>
      <h1 className="send-turn__target" data-target={target}>
        {target}
      </h1>
      <p className="send-turn__miss">{waitsLong ? "Wait for the check" : miss}</p>
      <span className={isReady ? "send-lamp is-ready" : "send-lamp"} role="status" data-testid="send-lamp">
        {isReady ? <Check aria-hidden="true" /> : <Minus aria-hidden="true" />}
        <span className="k-sr">{isReady ? "I have a picture, throw on" : "Wait a moment"}</span>
      </span>
      <p>After three darts, take them out</p>
    </div>
  );
}
