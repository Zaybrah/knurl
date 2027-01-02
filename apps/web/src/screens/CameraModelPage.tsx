import type { DetectorStatus } from "@knurl/protocol/detector";
import { turnDarts, type GameState } from "@knurl/rules";
import { Button, cx } from "@knurl/ui";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { openGameCamera } from "../backCamera";
import type { CameraLog } from "../cameraLog";
import { framePlace, type FrameSize } from "../cameraPicture";
import { isIdle, othersCountText, PhoneBar } from "../components/Bars";
import { BoardLines } from "../components/BoardLines";
import { CameraLogPanel } from "../components/CameraLogPanel";
import { CameraSigns } from "../components/CameraSigns";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { ClosedTwice } from "../components/ClosedTwice";
import { ExtraCheckLine } from "../components/ExtraCheckLine";
import { GameResult } from "../components/GameResult";
import { HowItStands } from "../components/HowItStands";
import { IsThisThe20 } from "../components/IsThisThe20";
import { MeasurePanel, wantsToMeasure } from "../components/MeasurePanel";
import { RuntimeLine } from "../components/RuntimeLine";
import { TrialLine, useTrial } from "../components/TrialLine";
import { OnTvSign, OnTvSwitch } from "../components/OnTvSwitch";
import { PlayerScore } from "../components/PlayerScore";
import { SaidTwenty } from "../components/SaidTwenty";
import { PicturesQuestion } from "../components/PicturesQuestion";
import { TrainingSwitch } from "../components/TrainingSwitch";
import {
  type Away,
  BEGIN_TOO,
  CHECK_THE_20,
  type Counted,
  countingText,
  countsTurn,
  type CountingText,
  DARTS_OUT_MS,
  mayStillSee,
  missedVisit,
  NOTHING_SEEN_MS,
  PRESS_HERE,
  PULLING_MS,
  SETTLE_MS,
  STILL_THERE_MS,
  stillThere,
  unasked,
  useAfter,
  WHOSE_BOARD,
  COUNTS,
} from "../counting";
import type { PhoneText } from "../askFirst";
import { bullOnCamera } from "../bullTexts";
import type { PhoneCounts } from "../counts/forPhone";
import type { DrawnBoard } from "../drawnBoard";
import type { ExtraCheck } from "../extraCheck";
import { currentTurn } from "../format";
import { savedLightTip, saveLightTip } from "../lightTip";
import { LOST_IN_GAME_MS, useShownCameras } from "../lobbyDevices";
import { useUpdating } from "../newVersion";
import { NOT_ADDED_MS, stillMissing } from "../notAdded";
import { useShownStatus, type ShownStatus } from "../shownStatus";
import type { Spot } from "../spotHints";
import type { Training } from "../training/useTraining";
import type { Twenty } from "../twenty";
import type { OnTv } from "../tvCamera/onTv";
import { cameraAllowed, useCameraStream } from "../useCameraStream";
import { useMedia } from "../useMedia";
import type { RoomConnection } from "../useRoom";
import { useRuns } from "../useRuns";

/** Nothing that is thrown counts then, and people should know. */
export const noGameText = (finished: GameState | null, testEvening: boolean) =>
  testEvening
    ? "Test evening: the camera only watches and its darts don't count. Score every dart on a remote."
    : finished
      ? "Darts don't count until the next game."
      : "Darts don't count yet. Start a game on the TV or a remote.";

const STATUS_TEXT: Record<Exclude<ShownStatus, "ready">, string> = {
  starting: "Starting",
  "no-board": "Board not in view",
  paused: "Camera paused",
  error: "Detector error",
  unavailable: "Camera unavailable",
};

const TONE: Record<ShownStatus, "ok" | "neutral" | "bad"> = {
  starting: "neutral",
  ready: "ok",
  "no-board": "bad",
  paused: "bad",
  error: "bad",
  unavailable: "bad",
};

/** Over the picture. Not for a lost board: people need the picture to aim. */
const OVER_PICTURE: Partial<Record<ShownStatus, string>> = {
  paused: "Not scoring. If this stays, reload the page.",
  error: "Not scoring. See Camera settings.",
  unavailable: "Not scoring. See Camera settings.",
};

const HINT_TEXT: Record<keyof Spot, string> = {
  "cut-off":
    "Aim the phone at the bull, until the whole board is in this picture. Still cut off? Move it back a little.",
  far: "The board is small in the picture, so the phone may lose it. Move the phone closer.",
  steep: "The phone sees the board at a steep angle, so scores may be less accurate. Move it more to the front.",
  glare: "The board looks pale. Does a lamp or the sun shine into the camera? Then it may miss darts.",
};
const PUT_AWAY = "Put away on this phone. You can turn it on again under Camera settings.";
const PUT_AWAY_MS = 10_000;

/** Same as in app.css: there the settings are below the first screen. */
const LANDSCAPE = "(orientation: landscape) and (max-height: 500px)";

/**
 * The camera page while the camera model scores: the picture at the top, small beside the score during a game, and
 * large for aiming when there is none. `children`: the visit's darts, the board and the buttons.
 */
export function CameraModelPage({
  code,
  room,
  game,
  useModel,
  detector,
  onVideo,
  drawn,
  log,
  training,
  onTv,
  computer,
  twenty,
  extra,
  checking,
  counted,
  onBoardEmpty,
  waiting,
  leftToPeople,
  missesDart,
  fixing,
  notRight,
  away,
  player,
  onUnavailable,
  onAsksDartsOut,
  onAsksEmpty,
  source,
  children,
}: {
  code: string;
  room: RoomConnection;
  game: GameState | null;
  /** False while the page still checks whether this server has the model. */
  useModel: boolean;
  detector: { status: DetectorStatus; message: string | null };
  onVideo: (v: HTMLVideoElement | null) => void;
  /** The board as the model sees it. */
  drawn: DrawnBoard;
  log: CameraLog;
  training: Training;
  /** This phone's camera on the TV. */
  onTv: OnTv;
  /** A computer that can look for this phone. Null without one in the room. */
  computer: PhoneCounts | null;
  /** Whether the camera is sure where the 20 is. */
  twenty: Twenty;
  /** The second model that checks it. */
  extra: ExtraCheck;
  /** It is checking the 20, for long enough to say so. */
  checking: boolean;
  /** What the camera counted for itself. */
  counted: Counted;
  /** Someone says that the board is empty. */
  onBoardEmpty: () => void;
  /** Which start of the camera waits for an empty board before it counts, if any. */
  waiting: number | null;
  /** The camera counts nothing in this turn (see EmptyFirst). */
  leftToPeople: boolean;
  /** It left out a dart in this turn (see AsideDart). */
  missesDart: boolean;
  /** Somebody is fixing a dart in the score: that comes before what the camera says. */
  fixing: PhoneText | null;
  /** For fixing a dart after the game. */
  notRight: ReactNode;
  /** What to say while the computer or the other home is up. */
  away: Away | null;
  /** Whose name and score show, when the darts below them aren't of who is up. */
  player: number | null;
  onUnavailable: (unavailable: boolean) => void;
  /** Whether this camera hasn't known for a few seconds now if the darts are out. */
  onAsksDartsOut: (asks: boolean) => void;
  /** Whether something in the board keeps this camera from counting every dart (see CountingText). */
  onAsksEmpty: (asks: boolean) => void;
  source: ReactNode;
  children: ReactNode;
}) {
  const { testEvening, bull } = room;
  const playing = (game !== null && !game.finished) || bull !== null;
  const { video, error } = useCameraStream(useModel, onVideo, openGameCamera);
  const landscape = useMedia(LANDSCAPE);
  const detected = useShownStatus(useModel ? detector.status : "starting", playing);
  const unavailable = error !== null || !cameraAllowed();
  useEffect(() => {
    onUnavailable(unavailable);
    return () => onUnavailable(false);
  }, [unavailable, onUnavailable]);
  const { doubts, sees, whose, answered, checks } = useSyncExternalStore(twenty.subscribe, twenty.current);
  const saidAt = useSyncExternalStore(twenty.subscribe, twenty.saidAt);
  // Without a picture, or without the board in it, that comes first.
  const unsureOfBoard = doubts && sees && useModel && !unavailable && !NO_PICTURE.has(detector.status);
  const doubtsTwenty = unsureOfBoard && !answered;
  // Until it has checked the 20, it is as when the camera starts. Also after somebody said that it is our board.
  const isChecking = checking && !doubts && sees && useModel && !NO_PICTURE.has(detector.status);
  const status: ShownStatus = unavailable
    ? "unavailable"
    : (unsureOfBoard && answered) || isChecking
      ? "starting"
      : detected;
  const withoutGame = unasked(counted.darts);
  const others = room.members.filter((m) => m.role === "camera" && m.clientId !== room.clientId);
  const shown = useShownCameras(room.members, LOST_IN_GAME_MS);
  const othersCount = testEvening || unavailable ? null : othersCountText(others);
  const asks = whose ? WHOSE_BOARD : CHECK_THE_20;
  const lost = useAfter(detector.status === "ready" ? null : "lost", LOST_MS);
  const { counting, unsure } = useCounting({
    // On a test evening it would tell what the camera counted, and people score on a remote.
    game: playing && !testEvening ? game : null,
    fourthDart: room.fourthDart,
    id: room.snapshot?.id,
    connected: room.status === "open",
    // What another camera counted, this one may just have seen later.
    alone: others.every(isIdle),
    othersSee: others.some(mayStillSee),
    anotherCounts: game !== null && countsTurn(others, shown, game.turnIndex),
    missing:
      missesDart &&
      game !== null &&
      !countsTurn(
        others.filter((m) => m.camera?.missesDart !== game.turnIndex),
        shown,
        game.turnIndex,
      ),
    ...{ notAdded: room.notAdded, saidNotAdded: room.saidNotAdded },
    answered: !room.pending.some((e) => e.waited),
    status,
    doubtsTwenty,
    seesBoard: status === "ready" && !lost,
    waiting,
    leftToPeople,
    away,
    counted,
    hints: drawn.hints,
  });
  useEffect(() => {
    onAsksDartsOut(unsure);
    return () => onAsksDartsOut(false);
  }, [unsure, onAsksDartsOut]);
  const asksEmpty = counting?.stuck === true;
  useEffect(() => {
    onAsksEmpty(asksEmpty);
    return () => onAsksEmpty(false);
  }, [asksEmpty, onAsksEmpty]);
  /** What people do then, but a problem of the camera comes first. */
  const forBull =
    bull && status === "ready" && !doubtsTwenty && !testEvening ? bullOnCamera(bull, waiting !== null) : null;
  const isNeutral = counting?.unsure === true || forBull?.isGood === false;
  const tone = doubtsTwenty ? "bad" : isNeutral ? "neutral" : TONE[status];
  const settings = useRef<HTMLDetailsElement>(null);
  const now = useRef<HTMLDivElement>(null);
  const question = useRef<HTMLParagraphElement>(null);
  /** The status opened the settings, for the question. They close when that is over. */
  const [ledThere, setLedThere] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The button goes, and something else would be under the finger. The status says that it worked.
  const countAgain = (after: () => void) => {
    after();
    settings.current!.open = false;
    settings.current!.querySelector("summary")!.focus({ preventScroll: true });
    now.current!.scrollIntoView({ block: "nearest" });
  };
  useEffect(() => {
    if (!ledThere || doubts) return;
    const { activeElement: at, body } = document;
    // Not when someone is tapping on the board already.
    const losesFocus = at === body || settings.current!.contains(at);
    settings.current!.open = false;
    if (losesFocus) settings.current!.querySelector("summary")!.focus({ preventScroll: true });
    now.current!.scrollIntoView({ block: "nearest" });
  }, [ledThere, doubts]);
  const [lightTip, setLightTip] = useState(savedLightTip);
  const turnLightTip = (on: boolean) => {
    setLightTip(on);
    saveLightTip(on);
  };
  /** Because the browser closed the page twice. */
  const isSlower = useRuns().why === "closed";
  const trialFailed = useTrial()?.failed !== undefined;
  const signs = <CameraSigns log={log} training={training} />;
  /** Under the status, in the place of what helps to aim. During a game people tap and throw there, so then it waits. */
  const mayAskComputer = computer !== null && !playing && !testEvening && useModel && !unavailable;
  const aboutComputer = mayAskComputer ? computer.state.asks : null;
  const computerSaid = mayAskComputer && !aboutComputer ? computer.trial.saidText(computer.state) : null;
  const spotHint = useSyncExternalStore(drawn.hints.subscribe, drawn.hints.current);
  const spot = useSyncExternalStore(drawn.hints.subscribe, drawn.hints.spot);
  /** The camera works, nobody plays, and nothing here asks for attention. */
  const calm =
    status === "ready" &&
    !playing &&
    !testEvening &&
    room.status === "open" &&
    !doubts &&
    !isChecking &&
    !isSlower &&
    !aboutComputer &&
    computerSaid === null &&
    !fixing &&
    spotHint === null &&
    !(lightTip && spot.glare === "better");
  // Whoever picks up the phone to follow the advice loses the board for a moment.
  const asksTwenty = doubtsTwenty || (ledThere && doubts && !answered && playing && useModel && !unavailable);
  const the20 = asksTwenty && (
    <IsThisThe20
      {...{ twenty, video, question }}
      saysWhy={!playing && !testEvening}
      away={!doubtsTwenty}
      whose={whose}
      onRight={(place) => countAgain(() => (whose ? twenty.isOurs(place) : twenty.answer(place)))}
    />
  );
  /** The same with the status itself: that stays where it is, and says that it worked. */
  const isEmpty = () => {
    onBoardEmpty();
    document.getElementById("camera-says")!.focus({ preventScroll: true });
  };
  // Only when someone presses for it: people may be tapping a dart.
  const toQuestion = () => {
    if (!settings.current!.open) setLedThere(true);
    settings.current!.open = true;
    question.current!.focus({ preventScroll: true });
    question.current!.scrollIntoView({ block: "start" });
  };
  /** The button goes, and the question comes. Without the board in view there is none yet. */
  const askAgain = () => {
    flushSync(twenty.askAgain);
    if (question.current) toQuestion();
    else settings.current!.querySelector("summary")!.focus({ preventScroll: true });
  };

  return (
    <main
      className="phone camera-model"
      data-state={playing ? "playing" : "aiming"}
      data-bull={bull !== null || undefined}
      data-slower={isSlower || undefined}
    >
      {wantsToMeasure() && <MeasurePanel onTv={onTv} playing={playing} counts={counting?.status === COUNTS} />}
      <div className="camera-screen">
        <div className="camera-bar">
          <div className="camera-bar__room">
            <PhoneBar
              code={code}
              room={room}
              context={testEvening ? "Test evening" : "Camera"}
              offlineLine="Offline · scores are safe"
            />
          </div>
          {landscape && signs}
        </div>
        {/* The picture keeps its place in the page: a new video element would restart the camera. */}
        <div className="camera-top">
          <Picture
            video={video}
            // People need the picture and its lines to see which number it takes for the 20.
            status={unsureOfBoard ? "ready" : status}
            doubts={unsureOfBoard}
            tone={tone}
            drawn={drawn}
            playing={playing}
            testEvening={testEvening}
            sign={
              <>
                <OnTvSign onTv={onTv} />
                {computer && (
                  <computer.trial.WhoSign
                    state={computer.state}
                    playing={playing && bull === null}
                    counts={status === "ready" && !doubtsTwenty && waiting === null}
                  />
                )}
              </>
            }
          />
          <div className="camera-side">
            <div className="camera-now" ref={now}>
              <p className="camera-status" role="status" id="camera-says" tabIndex={-1}>
                <span className={`dot dot--${tone}`} aria-hidden="true" />
                {fixing ? (
                  <span data-testid="detector-status">{fixing.status}</span>
                ) : playing && doubtsTwenty ? (
                  <button type="button" className="camera-status__ask" onClick={toQuestion}>
                    <span data-testid="detector-status">{asks}</span>
                  </button>
                ) : counting?.isEmpty ? (
                  <button
                    type="button"
                    className="camera-status__ask"
                    aria-label={
                      counting.others
                        ? `${counting.status}. Board empty? Count again`
                        : `${counting.status} Count again`
                    }
                    onClick={isEmpty}
                  >
                    <span data-testid="detector-status">{counting.status}</span>
                  </button>
                ) : (
                  <span data-testid="detector-status">
                    {doubtsTwenty
                      ? asks
                      : (counting?.status ??
                        forBull?.status ??
                        (status !== "ready"
                          ? STATUS_TEXT[status]
                          : testEvening
                            ? "Watching, not scoring"
                            : "Board found"))}
                  </span>
                )}
              </p>
              {playing && (
                <p
                  className={cx(
                    "camera-line",
                    fixing?.asks && "is-question",
                    !fixing && counting?.always && "is-always",
                  )}
                  role="status"
                  data-testid="counting-line"
                >
                  {fixing
                    ? fixing.line
                    : bull
                      ? doubtsTwenty
                        ? PRESS_HERE
                        : forBull?.line
                      : doubtsTwenty && testEvening
                        ? PRESS_HERE
                        : counting?.line}
                </p>
              )}
            </div>
            {bull ? (
              bull.up !== undefined && (
                <h2 className="camera-name" data-testid="camera-player">
                  {bull.config.players[bull.up]}
                  <span className="k-sr"> to throw</span>
                </h2>
              )
            ) : game && !game.finished ? (
              <div>
                <h2 className="camera-name" data-testid="camera-player">
                  {game.log.config.players[player ?? game.currentPlayer]}
                  {player === null && <span className="k-sr"> to throw</span>}
                </h2>
                <PlayerScore game={game} player={player ?? undefined} />
              </div>
            ) : (
              <>
                {game && <GameResult game={game} as="h2" className="phone-title" />}
                {notRight}
                {the20 ||
                  (computer && aboutComputer ? (
                    <computer.trial.ComputerQuestion
                      key={`${aboutComputer.name} ${aboutComputer.number}`}
                      computer={computer.computer}
                      about={aboutComputer}
                      onDone={() => document.getElementById("camera-says")!.focus({ preventScroll: true })}
                    />
                  ) : (
                    <p className="does-it-count" role="status" data-testid="does-it-count">
                      {withoutGame > 0 && !testEvening ? seenWithoutGame(withoutGame) : noGameText(game, testEvening)}
                    </p>
                  ))}
                {!doubtsTwenty && computerSaid && (
                  <p role="status" data-testid="computer-said">
                    {computerSaid}
                  </p>
                )}
                {!game && !doubtsTwenty && !aboutComputer && !computerSaid && (
                  <>
                    {(status === "no-board" || (status === "starting" && !checks)) && <p>{LIGHT_SIDE}</p>}
                    <Aim
                      status={status}
                      hints={drawn.hints}
                      checks={checks}
                      lightTip={lightTip}
                      onPutAway={() => turnLightTip(false)}
                    />
                    {!testEvening && status === "ready" && (
                      <p className="camera-reminder">
                        {isSlower
                          ? "The camera can be slower now, so check every turn. Why? See Camera settings."
                          : trialFailed
                            ? "The new camera model didn't work, so this phone uses the usual one. See Camera settings."
                            : "Experimental: check every turn."}
                      </p>
                    )}
                  </>
                )}
                {useModel && <PicturesQuestion training={training} calm={calm} settingsOpen={settingsOpen} />}
              </>
            )}
          </div>
        </div>
        {children}
      </div>
      <div className="camera-settings">
        <details
          ref={settings}
          data-testid="camera-settings"
          onToggle={(e) => {
            setSettingsOpen(e.currentTarget.open);
            if (!e.currentTarget.open) setLedThere(false);
          }}
        >
          <summary className={playing && asksTwenty ? "is-asking" : undefined}>
            {playing && asksTwenty ? asks : "Camera settings"}
          </summary>
          <div className="stack">
            {playing && the20}
            {counting?.isEmpty && (
              <div className="board-empty">
                <Button block onClick={() => countAgain(onBoardEmpty)} aria-describedby="board-empty-when">
                  The board is empty: count again
                </Button>
                <p id="board-empty-when" className="muted">
                  Only press this when no dart is left in the board.
                </p>
              </div>
            )}
            {source}
            {useModel && computer && !testEvening && (
              <computer.trial.WhereItCounts computer={computer.computer} state={computer.state} playing={playing} />
            )}
            {useModel && <ClosedTwice playing={playing} />}
            {useModel && saidAt !== null && <SaidTwenty at={saidAt} onAgain={askAgain} />}
            {useModel && (
              <ExtraCheckLine
                extra={extra}
                playing={playing}
                onTry={() =>
                  countAgain(() => {
                    extra.tryAgain();
                    twenty.checkAgain();
                  })
                }
              />
            )}
            {useModel && <TrialLine playing={playing} />}
            {useModel && <RuntimeLine />}
            {!lightTip && (
              <div className="light-tip">
                <p className="muted">The tip about light is off on this phone.</p>
                <Button
                  onClick={() => {
                    turnLightTip(true);
                    // The button goes.
                    settings.current!.querySelector("summary")!.focus({ preventScroll: true });
                  }}
                >
                  Turn it on again
                </Button>
              </div>
            )}
            {othersCount && (
              <p className="muted" data-testid="others-count">
                {othersCount}
              </p>
            )}
            {!testEvening && (
              <p className="muted">
                Camera scoring is experimental and makes mistakes, so check every turn. Tap the board to add a dart it
                missed. Is a dart wrong? Tap it in the score.
              </p>
            )}
            {!cameraAllowed() ? (
              <p role="alert" data-testid="camera-insecure">
                The camera needs a secure (HTTPS) connection. See the self-hosting guide for HTTPS options.
              </p>
            ) : (
              error !== null && <p role="alert">Camera unavailable: {error}</p>
            )}
            {useModel && detector.message && (
              <p
                className="muted"
                data-testid="detector-message"
                role={detector.status === "error" ? "alert" : undefined}
              >
                {detector.message}
              </p>
            )}
            {useModel && (
              <ErrorBoundary instead={null}>
                <OnTvSwitch onTv={onTv} />
              </ErrorBoundary>
            )}
            <TrainingSwitch training={training} room={room} />
            <CameraLogPanel log={log} training={training} available={useModel} />
          </div>
        </details>
        {!landscape && signs}
      </div>
    </main>
  );
}

const NO_PICTURE: ReadonlySet<DetectorStatus> = new Set(["paused", "error"]);

/** One look without the board is only a miss. After this somebody is in front of it. */
const LOST_MS = 500;

/**
 * What to say about counting during a game, or null when there is none, or the camera has a problem. `unsure`: for a few
 * seconds now it hasn't known whether the darts are out.
 */
function useCounting({
  game,
  fourthDart,
  id,
  connected,
  alone,
  othersSee,
  anotherCounts,
  missing,
  notAdded,
  saidNotAdded,
  answered,
  status,
  doubtsTwenty,
  seesBoard,
  waiting,
  leftToPeople,
  away,
  counted,
  hints,
}: {
  /** The game that is going on. */
  game: GameState | null;
  fourthDart: RoomConnection["fourthDart"];
  id: string | undefined;
  connected: boolean;
  /** No other camera counts darts in this room. */
  alone: boolean;
  /** Another camera may still see the darts. */
  othersSee: boolean;
  /** Another camera counts the darts of this turn. */
  anotherCounts: boolean;
  /** This one left out a dart in it, and no other camera can have counted that. */
  missing: boolean;
  notAdded: RoomConnection["notAdded"];
  saidNotAdded: () => void;
  /** The server has answered everything that waited for a connection. */
  answered: boolean;
  status: ShownStatus;
  doubtsTwenty: boolean;
  /** Now, while `status` waits a few seconds before it says that the board is gone. */
  seesBoard: boolean;
  waiting: number | null;
  leftToPeople: boolean;
  away: Away | null;
  counted: Counted;
  hints: DrawnBoard["hints"];
}): { counting: CountingText | null; unsure: boolean } {
  const place = game && id !== undefined ? { game: id, turn: game.turnIndex } : null;
  const visit = place && `${place.game} ${place.turn}`;
  const ready = status === "ready";
  const settled = useAfter(waiting === null ? null : String(waiting), SETTLE_MS, ready);
  const pulled = useAfter(visit, PULLING_MS);
  const without = waiting === null && counted.game !== id;
  const longWithout = useAfter(place && place.game, NOTHING_SEEN_MS, ready && without);
  const hint = useSyncExternalStore(hints.subscribe, hints.current);
  // Those of the computer or the other home aren't in this board.
  const darts = game && !away ? turnDarts(currentTurn(game)) : 0;
  const full = darts >= 3 || game?.turnClosed;
  // Not after an undo of the only dart: Darts out would fill the turn with misses.
  const outOfSight = darts > 0 && counted.unsure === true && waiting === null && connected;
  const longEnough = useAfter(
    outOfSight ? `${visit} ${darts} ${full}` : null,
    Math.max(0, DARTS_OUT_MS[full ? "full" : "open"] - (counted.goneFor ?? 0)),
    seesBoard,
  );
  const unsure = longEnough && seesBoard;
  // In a new game nobody has to repair the last one. And not one by one, while the answers come in.
  const isAbout = notAdded !== null && notAdded.game === id && game !== null && answered;
  const refused = isAbout ? stillMissing(notAdded, game) : null;
  // They are in the score, or somebody has added them. Later on that turn can't be seen any more.
  const isFixed = isAbout && refused === null;
  const said =
    game && place
      ? countingText({
          ...{
            status,
            doubtsTwenty,
            leftToPeople,
            away,
            anotherCounts,
            missing,
            notAdded: refused,
            waiting: waiting !== null,
            settling: !settled,
          },
          ...{ darts, over: game.turnClosed, connected },
          // Another camera still sees them, or it will end the turn.
          maybeOut: unsure && !othersSee,
          fourth: fourthDart === game.turnIndex,
          ...{ counted, place, pulling: !pulled, longWithout, hint },
          missed: alone && missedVisit(place.game, game, counted),
        })
      : null;
  // What goes first doesn't take its time away.
  const isSaid = useAfter(refused && `${id} ${refused.length}`, NOT_ADDED_MS, said?.always === true);
  useEffect(() => {
    if (isSaid || isFixed) saidNotAdded();
  }, [isSaid, isFixed, saidNotAdded]);
  const isStillThere = useAfter(
    said?.asks ? `${visit} ${waiting} ${said.status}` : null,
    STILL_THERE_MS[full ? "full" : "open"],
    ready,
  );
  // Not for each turn again: the other camera ends those.
  const isLeftOut = useAfter(said?.others ? `${id} ${waiting}` : null, STILL_THERE_MS.full, ready);
  const instead =
    said?.asks && isStillThere
      ? stillThere({ over: game!.turnClosed, darts, connected })
      : said?.others && isLeftOut && connected
        ? BEGIN_TOO
        : null;
  return {
    counting: instead ?? said,
    unsure,
  };
}

const seenWithoutGame = (darts: number) =>
  darts === 1
    ? "Dart seen, but there's no game. Take it out, then start one."
    : "Darts seen, but there's no game. Take them out, then start one.";

const AIM_TEXT: Partial<Record<ShownStatus, string>> = {
  ready: "The real 20 must be between the long lines, and the others on the wires. If not, move the phone.",
  "no-board": "Aim at the bull, with the whole board in view. Still not found? Move closer, or more to the front.",
  starting: "Getting the camera ready. The first time, this downloads about 31 MB.",
};
const CHECKS = "Checking which number is the 20.";
const UPDATING = "Updating Knurl. The page reloads by itself in a few seconds.";
/** Only while people still place the phone. One that already sees the board shouldn't be moved for it. */
const LIGHT_SIDE = "Does the light come from one side? Put the phone on that side.";

interface Aiming {
  status: ShownStatus;
  hints: DrawnBoard["hints"];
  /** False when somebody put it away: then nothing is said about light. */
  lightTip: boolean;
  onPutAway: () => void;
}

function Aim({ status, checks, ...rest }: Aiming & { checks: boolean }) {
  const starting = useUpdating() ? UPDATING : checks ? CHECKS : AIM_TEXT.starting;
  const text = status === "starting" ? starting : AIM_TEXT[status];
  const instruction = text ? <p>{text}</p> : null;
  return (
    <ErrorBoundary instead={instruction}>
      <Hint status={status} {...rest} otherwise={instruction} />
    </ErrorBoundary>
  );
}

/** What would help the camera to see the board better: moving the phone comes first then. */
function Hint({ status, hints, lightTip, onPutAway, otherwise }: Aiming & { otherwise: ReactNode }) {
  const found = useSyncExternalStore(hints.subscribe, hints.current);
  const all = useSyncExternalStore(hints.subscribe, hints.spot);
  const spot: Spot = lightTip ? all : { ...all, glare: "unknown" };
  const ready = status === "ready";
  const hint = ready ? (found ?? (spot.glare === "better" ? "glare" : null)) : null;
  const text = useRef<HTMLParagraphElement>(null);
  const [presses, setPresses] = useState(0);
  const isSaid = useAfter(presses > 0 ? String(presses) : null, PUT_AWAY_MS);
  const isPutAway = ready && !hint && !lightTip && presses > 0 && !isSaid;
  useEffect(() => hints.restart(), [hints, status]);
  return (
    <>
      {ready && <HowItStands spot={spot} />}
      <p ref={text} className="camera-hint" role="status" tabIndex={-1} data-testid="camera-hint">
        {hint ? HINT_TEXT[hint] : isPutAway && PUT_AWAY}
      </p>
      {hint === "glare" && (
        <Button
          className="camera-hint__answer"
          onClick={() => {
            onPutAway();
            setPresses((n) => n + 1);
            // The button goes, and what it did stands there.
            text.current!.focus({ preventScroll: true });
          }}
        >
          No, it's the board
        </Button>
      )}
      {!hint && !isPutAway && otherwise}
    </>
  );
}

/** The camera's picture, cut to the square in which the model looks for the board. */
function Picture({
  video,
  status,
  tone,
  drawn,
  playing,
  testEvening,
  doubts,
  sign,
}: {
  video: RefObject<HTMLVideoElement | null>;
  status: ShownStatus;
  tone: "ok" | "neutral" | "bad";
  drawn: DrawnBoard;
  playing: boolean;
  testEvening: boolean;
  /** The camera isn't sure where the 20 is. */
  doubts: boolean;
  /** Bottom left, where the board isn't. */
  sign: ReactNode;
}) {
  const [frame, setFrame] = useState<FrameSize | null>(null);
  const picture = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(picture.current!);
    return () => observer.disconnect();
  }, []);
  const problem = OVER_PICTURE[status];
  const over = testEvening ? problem?.replace("Not scoring.", "Not watching.") : problem;
  const dimmed = over !== undefined || status === "starting";
  // The camera's picture can change shape when the phone is turned.
  const measure = ({ currentTarget: v }: { currentTarget: HTMLVideoElement }) => {
    if (v.videoWidth) setFrame({ width: v.videoWidth, height: v.videoHeight });
  };
  return (
    <div ref={picture} className={`camera-picture is-${tone}`} data-dimmed={dimmed}>
      <video
        ref={video}
        style={frame ? framePlace(frame) : undefined}
        playsInline
        muted
        onLoadedMetadata={measure}
        onResize={measure}
        aria-label="Camera picture"
        data-testid="camera-video"
      />
      {frame && !dimmed && (
        <ErrorBoundary instead={null}>
          <BoardLines
            board={drawn}
            frame={frame}
            width={width}
            playing={playing}
            darts={!testEvening}
            label={!doubts}
          />
        </ErrorBoundary>
      )}
      {over && (
        <p className="camera-picture__text" role={status === "paused" ? undefined : "alert"}>
          {over}
        </p>
      )}
      <ErrorBoundary instead={null}>{sign}</ErrorBoundary>
    </div>
  );
}
