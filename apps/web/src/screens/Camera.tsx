import type { DetectionResult } from "@knurl/detector-onnx";
import { manualDetector, type DetectorEvent, type PhonePlace } from "@knurl/protocol/detector";
import type { ServerMessage } from "@knurl/protocol";
import { DARTS_PER_TURN, isSegment, type Dart } from "@knurl/rules";
import { Board, Button, DartSlots } from "@knurl/ui";
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { bothLogs } from "../cameraLog";
import { cameraSays, computersTurn, doubleTap } from "../computersTurn";
import { type CameraModelDetector, cameraModelDetector, extraCheck, modelInstalled } from "../cameraModel";
import { cameraViews, pictureGame, type CameraView, type Now } from "../cameraView";
import { PhoneBar } from "../components/Bars";
import { CameraLogPanel, useCameraLog } from "../components/CameraLogPanel";
import { CameraSigns } from "../components/CameraSigns";
import { FixRow } from "../components/FixRow";
import { NotRight } from "../components/NotRight";
import { BoardChoice } from "../components/BoardChoice";
import { isFinal, RoomUnavailable } from "../components/RoomUnavailable";
import { TrainingSwitch } from "../components/TrainingSwitch";
import { BullChoice } from "../components/ThrowForBull";
import { SOURCES, TappingPanel, WhoCounts, type Source } from "../components/WhoCounts";
import { countedAfter, countedIn, NOTHING_COUNTED, placeOf, useAfter, withoutOne } from "../counting";
import { useTrial, type Trial } from "../counts/inAddress";
import { DrawnBoard, drawingLast } from "../drawnBoard";
import { elsewhereSays, isElsewhere, LEG_OVER } from "../elsewhere";
import { EmptyFirst } from "../emptyFirst";
import { reportError } from "../errors";
import { CHECK_URL } from "../extraCheck";
import { CHECK_DARTS, currentTurn, slotsFor, turnAt, visitTotal } from "../format";
import { KEPT_KEY, keptTwenty } from "../keptTwenty";
import { LightMeter } from "../light";
import { logAbout } from "../logAbout";
import { whatHappened } from "../happened";
import { withPending, type QueuedCommand } from "../pending";
import { isSaving, useInRoom, useScoringFirst, useTraining } from "../training/useTraining";
import { useRuns } from "../useRuns";
import { OnTv } from "../tvCamera/onTv";
import { Touches } from "../touches";
import { Twenty } from "../twenty";
import { cut } from "../askFirst";
import { AsideDart } from "../asideDart";
import { sizeAtMost, sizeNow } from "../cameraSize";
import { useCameraStatus } from "../useCameraStatus";
import { visitEnds } from "../visitEnds";
import { whichBoard } from "../whichBoard";
import { cameraAllowed } from "../useCameraStream";
import { useDetector } from "../useDetector";
import { useFixDart } from "../useFixDart";
import { forgetOldNotes, keepOpenNote } from "../openNote";
import { newOp, useRoom, type PendingEntry } from "../useRoom";
import { useWakeLock } from "../useWakeLock";
import { currentModel, subscribeTrial } from "../whichModel";
import { GameResult } from "../components/GameResult";
import { CameraModelPage, noGameText } from "./CameraModelPage";

const SOURCE_KEY = "knurl.cameraSource";
/** So long a phone waits to hear whether there is a model. Then people can at least tap. */
const CHECK_MS = 5000;
/** During a game a check of the 20 is only worth a word after this long. */
const CHECKING_MS = 1000;

/** Null on a phone that never chose: then it is asked. */
function savedSource(): Source | null {
  try {
    const saved = localStorage.getItem(SOURCE_KEY);
    return saved === "model" || saved === "manual" ? saved : null;
  } catch {
    return null;
  }
}

/**
 * The camera role: detectors report darts and takeouts to the room. Tapping the board always works; the
 * camera model runs alongside it when this server has the model file and the phone chose it.
 */
export function Camera({ code }: { code: string }) {
  const trial = useTrial("computer");
  return trial === "loading" ? <main className="phone" aria-busy="true" /> : <CameraPage code={code} trial={trial} />;
}

function CameraPage({ code, trial }: { code: string; trial: Trial | null }) {
  const log = useCameraLog();
  const training = useTraining(code);
  const logs = useMemo(() => bothLogs(log, training.log), [log, training]);
  const meter = useMemo(() => new LightMeter(undefined, reportError), []);
  const tipMeter = useMemo(() => new LightMeter(undefined, reportError, true), []);
  const happened = useMemo(() => whatHappened(), []);
  const ends = useMemo(() => visitEnds(), []);
  const aside = useMemo(() => new AsideDart(), []);
  const onTv = useMemo(() => new OnTv(code), [code]);
  /** That looks for this phone. Not the one that people play against. */
  const looker = useMemo(() => trial?.computerFor(code, logs.who) ?? null, [trial, code, logs]);
  const observer = useMemo(
    () => ({
      sent: (c: QueuedCommand) => logs.sent(c),
      received: (m: ServerMessage) => {
        logs.received(m);
        if (m.type === "state" && m.cause?.command.type === "correct") meter.soon();
        happened.received(m);
        ends.received(m);
        aside.received(m);
        training.received(m);
        onTv.received(m);
        looker?.received(m);
      },
    }),
    [logs, meter, ends, aside, training, onTv, happened, looker],
  );
  const room = useRoom(code, "camera", observer);
  const { snapshot, pending, ahead, forBull, turn: turnInGame, queue } = room;
  /** The throw for the bull is one turn: it goes on while some throw again. */
  const turn = useCallback(() => forBull()?.expect.game ?? turnInGame(), [forBull, turnInGame]);
  useEffect(() => happened.connected(room.status === "open", pending.length), [happened, room.status, pending]);
  const manual = useMemo(() => manualDetector(), []);
  // The game with this phone's darts still on their way, like the remote shows it. Not what the model
  // has sent: another camera may have reported that dart already, or still see darts after this one's takeout.
  const game = useMemo(() => {
    if (!snapshot) return null;
    const fromModel = ({ command: c }: PendingEntry) =>
      c.type === "throw" ? c.source !== manual.id : c.type === "takeout" && c.view !== undefined;
    const shown = pending.filter((e) => !(e.sent && fromModel(e)));
    return withPending(
      snapshot,
      shown.map((e) => e.command),
      room.board,
    ).game;
  }, [snapshot, pending, manual, room.board]);
  useScoringFirst(training, pending.length > 0, game);
  useInRoom(training, room.status);
  const closedTwice = useRuns().why === "closed";
  useEffect(() => training.closedTwice(closedTwice), [training, closedTwice]);
  useWakeLock(true);
  const [source, setSource] = useState<Source | null>(savedSource);
  // null while checking whether this server has the model file. An answer that comes late still counts.
  const [installed, setInstalled] = useState<boolean | "unknown" | null>(null);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => setInstalled((i) => i ?? "unknown"), CHECK_MS);
    void modelInstalled().then((answer) => live && setInstalled(answer));
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);
  /** The model was there when the page opened, but Knurl was updated since, and has another one now. */
  const [modelGone, setModelGone] = useState(false);
  const useModel = source === "model" && installed === true && !modelGone;
  const chooseSource = (next: Source) => {
    setSource(next);
    try {
      localStorage.setItem(SOURCE_KEY, next);
    } catch {
      // Private mode: the choice lasts until the page is closed.
    }
  };
  const [counted, setCounted] = useState(NOTHING_COUNTED);
  const countedVisit = useMemo(
    () => ({
      visitOver: () => setCounted((c) => countedAfter(c, "over")),
      visitBack: () => setCounted((c) => countedAfter(c, "back")),
      goesOn: (turn: number) => setCounted((c) => countedIn(c, turn)),
      noDart: (_: unknown, left: number) => {
        const now = ahead();
        if (now) setCounted((c) => withoutOne(c, now.expect, left));
      },
    }),
    [ahead],
  );
  /** Which start of the camera waits for an empty board before it counts, if any. */
  const [waiting, setWaiting] = useState<number | null>(null);
  /** The turn that is left to people (see EmptyFirst): the game and the turn. */
  const [left, setLeft] = useState<string | null>(null);
  /** The camera can't be opened, or isn't allowed: then the model never gets a picture, and never says so. */
  const [unavailable, setUnavailable] = useState(false);
  /** The camera hasn't known for a few seconds now if the darts are out: the others in the room can say so as well. */
  const [asksDartsOut, setAsksDartsOut] = useState(false);
  /** The camera keeps seeing something in the board that should be out, and doesn't count all darts. */
  const [asksEmpty, setAsksEmpty] = useState(false);
  // Everyone in the room is told, also before the first picture. Without the model there are none.
  const saving = useSyncExternalStore(training.subscribe, () => isSaving(training.current()));
  // The log on this phone goes along with the one that goes to the server, so it can be saved as a file here too.
  const logging = useSyncExternalStore(training.subscribe, () => training.current().logging);
  useEffect(() => {
    // Not when someone records by hand already.
    const now = log.current;
    if (!logging || now().recording) return;
    log.start(logAbout(), true);
    return () => {
      if (now().quiet) void log.stop();
    };
  }, [logging, log]);
  // A log can begin before the model does. When another model runs than it said, it begins again.
  useEffect(() => {
    let model = currentModel();
    return subscribeTrial(() => {
      const { recording, quiet } = log.current();
      const isSame = currentModel().file === model.file;
      model = currentModel();
      if (!recording || isSame) return;
      void log.stop();
      log.start(logAbout(), quiet);
    });
  }, [log]);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  useEffect(() => training.watches(video), [training, video]);

  const modelViews = useMemo(() => cameraViews(newOp), []);
  const viewGoesOn = useMemo(
    () => ({ visitOver: () => undefined, visitBack: () => undefined, goesOn: modelViews.goesOn }),
    [modelViews],
  );
  const emptyFirst = useMemo(() => {
    const onWait = (start: number | null) => {
      setWaiting(start);
      // What people tapped in while it waited says nothing about the camera.
      if (start === null) setCounted((c) => countedAfter(c, "counts", ahead()?.expect));
    };
    // On a test evening its darts don't count at all, and the pictures of them shouldn't wait.
    const onLeft = (leaves: string | null) => {
      setLeft(leaves);
      if (leaves !== null) return;
      ends.countsAgain();
      setCounted((c) => countedAfter(c, "counts", ahead()?.expect));
    };
    return new EmptyFirst(
      () => ((ahead() ?? forBull())?.testEvening ? false : turn()),
      onWait,
      modelViews.emptyBoard,
      // Those of the computer or the other home were never in this board, and such a turn is never left to people.
      () => {
        const now = ahead();
        return now && !now.away ? now.expect.darts : 0;
      },
      onLeft,
    );
  }, [turn, ahead, forBull, modelViews, ends]);
  const drawn = useMemo(() => new DrawnBoard(), []);
  const drawingFailed = useCallback(
    (e: unknown) => {
      reportError(e);
      drawn.takeAway();
    },
    [drawn],
  );
  const picture = useMemo(() => pictureGame(ahead), [ahead]);
  const bullPicture = useMemo(() => pictureGame(forBull), [forBull]);
  const touches = useMemo(() => new Touches(), []);
  useEffect(() => touches.listen(window), [touches]);
  const twenty = useMemo(
    () => new Twenty((note) => logs.twenty(note), happened.now, touches.busy, keptTwenty(CHECK_URL)),
    [logs, happened, touches],
  );
  useEffect(() => {
    // Only for what another tab does. Without a key everything was deleted.
    const hears = ({ key }: StorageEvent) => {
      if (key === KEPT_KEY || key === null) twenty.hearOfTabs();
    };
    window.addEventListener("storage", hears);
    return () => window.removeEventListener("storage", hears);
  }, [twenty]);
  const extra = useMemo(() => extraCheck(), []);
  useEffect(() => {
    // Not when it is only looked at again.
    const away = (e: Event) => (e.type === "pagehide" || document.visibilityState === "hidden") && extra.close();
    window.addEventListener("pagehide", away);
    document.addEventListener("visibilitychange", away);
    return () => {
      window.removeEventListener("pagehide", away);
      document.removeEventListener("visibilitychange", away);
      extra.close();
    };
  }, [extra]);
  const board = useMemo(() => whichBoard(turn, twenty.isSure), [turn, twenty]);
  const model: CameraModelDetector = useMemo(
    () =>
      cameraModelDetector(
        modelViews.emptyBoard,
        drawingLast<[DetectionResult, HTMLVideoElement, CanvasImageSource | null, boolean, (PhonePlace | null)?]>(
          (result, video, _frame, counts, phone) => {
            if (counts) emptyFirst.look(result);
            const { width, height } = result.frame;
            const sizes = () => ({ now: sizeNow(video), most: sizeAtMost(video) });
            logs.frame(result, width, height, sizes, model.wasLoadedAnew(), model.runs(), phone);
          },
          (result, video, frame, counts) => {
            drawn.seen(result, result.frame, video.clientWidth / result.frame.width);
            // During a game nobody should move a phone that works.
            const light = ahead() || forBull() ? null : tipMeter.look(result, frame, counts);
            if (light) drawn.lit(light);
          },
          drawingFailed,
          (result, video, frame, counts) => {
            onTv.look(result, video);
            // A picture from before the last change would get the darts from after it. And without the right 20 it would
            // get the wrong numbers.
            training.look(result, counts && picture.isSame() ? frame : null, () => {
              const now = ahead();
              if (!now || now.game.finished || now.away) return null;
              return { ...now.expect, segments: currentTurn(now.game).darts.map((d) => d.segment) };
            });
            if (!log.current().recording && !training.current().logging) return;
            const light = meter.look(result, frame, counts);
            if (light) logs.light(light);
          },
        ),
        () => {
          picture.taken();
          bullPicture.taken();
        },
        twenty,
        board.now,
        extra,
        () => (ahead()?.expect.darts ?? 0) === 0,
        logs.leftOut,
        undefined,
        (isEmpty) => looker?.look(isEmpty),
      ),
    [
      modelViews,
      emptyFirst,
      log,
      logs,
      meter,
      tipMeter,
      drawn,
      drawingFailed,
      training,
      ahead,
      forBull,
      picture,
      bullPicture,
      onTv,
      twenty,
      board,
      extra,
      looker,
    ],
  );
  useEffect(() => forgetOldNotes(), []);
  useEffect(() => {
    if (!useModel) return;
    const doing = () => (extra.isLoading ? "check-loads" : extra.ready ? "check" : model.doing());
    return keepOpenNote(doing, model.looks, logs.lostPage);
  }, [useModel, extra, model, logs]);
  const inBull = room.bull !== null;
  // With one dart too many the server asks who was closest.
  useEffect(() => model.roomFor(inBull ? DARTS_PER_TURN + 1 : DARTS_PER_TURN), [model, inBull]);
  // Darts and takeouts go through the queue with the position they were made for, so one that crosses
  // a remote's Next (a late dart, a takeout in flight) is refused by the server instead of landing on
  // the next player's visit or skipping a player.
  const onEvent = useCallback(
    (id: string, viewOf: (e: DetectorEvent, now: Now | null) => CameraView | undefined) => (e: DetectorEvent) => {
      const inGame = id === model.id ? picture.place() : ahead();
      const now = inGame ?? (id === model.id ? bullPicture.place() : null);
      const view = viewOf(e, now && { game: now.expect.game, turn: now.expect.turn, seq: now.seq });
      if (id === model.id) setCounted((c) => countedAfter(c, e, placeOf(inGame)));
      // On a test evening people score, and nobody may see what the model counted.
      if (!now || (id === model.id && now.testEvening)) return;
      if (e.type === "dart") {
        const { segment, x, y, confidence } = e.dart;
        if (!isSegment(segment)) return;
        const dart = {
          segment,
          ...(x !== undefined && y !== undefined && { x, y }),
          ...(confidence !== undefined && { confidence }),
        };
        queue({ type: "throw", dart, source: id, ...(view && { view }) }, now.expect);
      } else if (e.type === "takeout") {
        // The server knows which darts the model saw, so its takeout never ends another player's visit.
        queue({ type: "takeout", ...(id === manual.id && { source: id }), ...(view && { view }) }, now.expect);
        if (id === manual.id) ends.clear(now.expect.turn);
      }
    },
    [ahead, queue, manual, ends, model, picture, bullPicture],
  );
  // Not on Darts out: without it that is a person's choice, not something the camera saw.
  const manualOnEvent = useMemo(
    () => onEvent(manual.id, (e) => (e.type === "dart" ? modelViews.ofTap() : undefined)),
    [onEvent, manual, modelViews],
  );
  const modelOnEvent = useMemo(() => {
    const count = onEvent(model.id, modelViews.of);
    return drawingLast<[DetectorEvent]>(
      (e) => {
        const counts = emptyFirst.passes(e);
        logs.saw(e, counts);
        board.event(e, counts);
        // A dart that was set aside after a takeout is of the turn after that, which `ahead` knows already.
        const now = e.type === "dart" ? picture.place() : ahead();
        const asks = counts && now && !now.testEvening && !now.away;
        aside.event(e, asks ? now.expect : null);
        if (counts) count(e);
      },
      // A dart that doesn't count is still one that the camera sees.
      (e) => {
        ends.event(e);
        drawn.event(e);
      },
      drawingFailed,
      (e) => emptyFirst.passed && training.event(e),
    );
  }, [
    onEvent,
    model,
    modelViews,
    emptyFirst,
    logs,
    board,
    aside,
    ahead,
    picture,
    ends,
    drawn,
    drawingFailed,
    training,
  ]);
  /** What the model hears, in the log. */
  const told = useMemo(
    () => ({
      visitOver: (early?: boolean, landing?: boolean) => logs.told("over", { early, landing }),
      visitBack: () => logs.told("back"),
      touched: () => logs.told("touched"),
      newGame: () => logs.told("new-game"),
    }),
    [logs],
  );
  useEffect(
    () => ends.follow(model, emptyFirst, drawn, countedVisit, viewGoesOn, told),
    [ends, model, emptyFirst, drawn, countedVisit, viewGoesOn, told],
  );
  // Stopped, or the camera is off: keep no picture. This runs after the detector has let go of its own.
  const looking = useModel && video !== null;
  useEffect(() => (looking ? () => training.release() : undefined), [looking, training]);
  useDetector(manual, null, manualOnEvent);
  // Without a video it never starts: the model only runs while chosen and the camera is on.
  const modelState = useDetector(model, useModel ? video : null, modelOnEvent);
  const hasFailed = useModel && modelState.status === "error";
  useEffect(() => {
    if (!hasFailed) return;
    let live = true;
    void modelInstalled().then((answer) => live && answer === false && setModelGone(true));
    return () => {
      live = false;
    };
  }, [hasFailed]);
  const { doubts, answered, checks } = useSyncExternalStore(twenty.subscribe, twenty.current);
  // During a game most checks are over before anybody has to know.
  const checking = useAfter(checks ? "checks" : null, game && !game.finished ? CHECKING_MS : 0) && looking;
  // The game can be further already than the camera's last look.
  const leavesTurn = looking && snapshot && game && left === `${snapshot.id} ${game.turnIndex}` ? game.turnIndex : null;
  const missing = useSyncExternalStore(aside.subscribe, aside.current);
  const missesDart =
    looking && missing && game && missing.game === snapshot?.id && missing.turn === game.turnIndex && !game.turnClosed
      ? missing.turn
      : null;
  useCameraStatus(
    room,
    source === "model" && installed === null ? null : useModel,
    unavailable
      ? "error"
      : (waiting !== null || left !== null || (doubts && looking) || checking) && modelState.status !== "error"
        ? "starting"
        : modelState.status,
    modelViews.id,
    model.lastFrameAt,
    saving && useModel,
    counted.unsure === true && waiting === null,
    asksDartsOut,
    useSyncExternalStore(onTv.subscribe, () => onTv.current().says),
    // After an answer nobody has to look at the phone.
    doubts && !answered && looking,
    leavesTurn,
    missesDart,
    asksEmpty,
  );
  const { send, status: connection } = room;
  useEffect(() => onTv.connected(connection === "open" ? (m) => send(m, true) : null), [onTv, connection, send]);
  const seen = unavailable ? "unavailable" : modelState.status;
  useEffect(() => onTv.camera(looking, seen), [onTv, looking, seen]);
  useEffect(() => () => onTv.close(), [onTv]);
  useEffect(() => looker?.connected(connection === "open" ? (m) => send(m, true) : null), [looker, connection, send]);
  // Pictures only go to a computer during a game in which this camera counts.
  const countsIn = looking && game && !game.finished && !room.testEvening ? (snapshot?.id ?? null) : null;
  useEffect(() => looker?.playing(countsIn), [looker, countsIn]);
  useEffect(() => () => looker?.close(), [looker]);

  const elsewhere = game !== null && isElsewhere(game, room.board);
  /** A turn at this board that is over, with a dart that is probably wrong. The other home is up already. */
  const check = elsewhere && room.fourthDart !== null && turnAt(game, room.fourthDart) ? room.fourthDart : null;
  const fix = useFixDart(room, game, true, check);
  /** Null: it was never a dart. */
  const answer = (dart: Dart | null) => {
    // The row that had the focus goes.
    if (fix.answer(dart)) document.getElementById("camera-says")?.focus({ preventScroll: true });
  };
  const tap = (dart: Dart) => {
    if (fix.selected) answer(dart);
    // Otherwise it can be the second half of a double tap on an answer.
    else if (!fix.isSettling()) manual.tap(dart);
  };

  const computer = computersTurn(game, room.waitsForDarts);
  // Either home can start the next leg.
  const isNextLeg = computer === "won" || (elsewhere && room.board !== undefined && game.legWinner !== null);
  const afterNextLeg = useMemo(() => doubleTap(), []);
  useLayoutEffect(() => (isNextLeg ? afterNextLeg.begins : undefined), [isNextLeg, afterNextLeg]);

  if (isFinal(room.status)) return <RoomUnavailable code={code} status={room.status} move={room.move} role="camera" />;
  // Without a board nobody knows for whom its darts are.
  if (room.boards && room.board === undefined) return <BoardChoice code={code} role="camera" room={room} />;
  const players = game?.log.config.players ?? [];
  const current = game && !game.finished ? currentTurn(game) : undefined;
  const away = computer
    ? cameraSays(computer, players.length)
    : !elsewhere
      ? null
      : isNextLeg
        ? LEG_OVER
        : check !== null
          ? { status: CHECK_DARTS, line: "Wrong one? Tap it." }
          : elsewhereSays(room);
  /** What somebody fixes in a turn that is over goes first. */
  const says =
    check !== null && fix.onCamera
      ? fix.onCamera
      : check !== null && away
        ? // No name stands beside those darts here.
          { ...away, line: `${cut(players[turnAt(game!, check)!.player]!)}'s darts. ${away.line}` }
        : away;
  const connected = room.status === "open";

  // Not `useModel`: a phone that scores with the model doesn't show the tapping page first while it checks for it.
  const modelPage = source === "model" && (installed === true || installed === null) && !modelGone;
  const sourceChoice = (
    <label className="pill source-choice">
      <span className="k-sr">Scoring source</span>
      <select
        aria-label="Scoring source"
        value="model"
        onChange={(e) => chooseSource(e.target.value === "model" ? "model" : "manual")}
        className="input"
      >
        {SOURCES.map(({ source: value, name }) => (
          <option key={value} value={value}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
  const choose = (index: number) => fix.choose({ game: snapshot!.id, turn: check ?? game!.turnIndex, index });
  const notRight = game?.finished && (
    <NotRight game={game} fix={fix} says={fix.fixed?.text ?? null} connected={connected} onChoose={choose} />
  );
  const canTap = connected && away === null;
  const canAim = canTap || (connected && fix.selected !== null);
  // The darts of the other home aren't in this board.
  const shown = check !== null ? turnAt(game!, check) : elsewhere ? undefined : current;
  const scoring = game && !game.finished && (
    <>
      <div className="camera-slots">
        <DartSlots
          darts={slotsFor(shown, game.kind)}
          total={visitTotal(shown)}
          current={game.turnClosed || elsewhere ? undefined : current?.darts.length}
          selected={fix.selected?.index}
          onSlotClick={canTap || (connected && check !== null) ? choose : undefined}
          label={check === null ? "This visit" : "Your last visit"}
        />
      </div>
      <div className="remote-board" aria-disabled={!canAim}>
        <Board
          onSelect={canAim ? (s) => tap({ segment: s.segment, x: s.x, y: s.y }) : undefined}
          // Not while somebody fixes a dart: that can be another one.
          hit={shown?.darts.at(-1) && !fix.selected ? [shown.darts.at(-1)!.segment] : []}
          label={
            fix.selected
              ? `Dartboard. Tap where dart ${fix.selected.index + 1} landed.`
              : "Dartboard. Tap where the dart landed."
          }
        />
      </div>
      {fix.selected ? (
        <FixRow answers={fix.answers} disabled={!connected} onAnswer={answer} />
      ) : (
        <div className="remote-actions" style={{ gridTemplateColumns: "1fr 1.6fr" }}>
          <Button onClick={() => tap({ segment: "MISS" })} disabled={!canTap}>
            Miss
          </Button>
          <Button
            variant={isNextLeg || computer === "waits" || (game.turnClosed && !away) ? "primary" : "secondary"}
            onClick={() => !fix.isSettling() && (isNextLeg || afterNextLeg.isOver()) && manual.takeout()}
            disabled={!connected || (away !== null && computer !== "waits" && !isNextLeg)}
          >
            {isNextLeg ? "Next leg" : "Darts out"}
          </Button>
        </div>
      )}
    </>
  );
  const bull = room.bull && <BullChoice bull={room.bull} room={room} />;
  if (modelPage) {
    return (
      <CameraModelPage
        code={code}
        room={room}
        game={game}
        useModel={useModel}
        detector={modelState}
        onVideo={setVideo}
        drawn={drawn}
        log={log}
        training={training}
        onTv={onTv}
        computer={trial && looker && <trial.ComputerPanel computer={looker} />}
        twenty={twenty}
        extra={extra}
        checking={checking}
        counted={counted}
        onBoardEmpty={ends.boardIsEmpty}
        waiting={waiting}
        leftToPeople={leavesTurn !== null}
        missesDart={missesDart !== null}
        fixing={current && (!away || check !== null) ? fix.onCamera : null}
        notRight={notRight}
        away={away}
        player={check === null ? null : shown!.player}
        onUnavailable={setUnavailable}
        onAsksDartsOut={setAsksDartsOut}
        onAsksEmpty={setAsksEmpty}
        source={sourceChoice}
      >
        {bull ?? scoring}
      </CameraModelPage>
    );
  }

  // Not before it's known whether there is anything to choose.
  if (source === null && (installed === true || installed === null) && cameraAllowed())
    return (
      <main className="phone">
        <PhoneBar code={code} room={room} context="Camera" />
        {installed && <WhoCounts onChoose={chooseSource} />}
      </main>
    );

  return (
    <main className="phone">
      <PhoneBar code={code} room={room} context={room.testEvening ? "Test evening" : "Tapping"} />
      <TappingPanel
        why={
          installed === false
            ? "no-model"
            : !cameraAllowed()
              ? "not-secure"
              : installed === "unknown"
                ? "unchecked"
                : modelGone
                  ? "updated"
                  : null
        }
        // While people throw for the bull there is no board to tap on.
        playing={game !== null && !game.finished}
        onCamera={installed === true ? () => chooseSource("model") : undefined}
      >
        {/* No pictures while someone taps: only what the model sees is saved. */}
        <CameraSigns log={log} training={null} />
      </TappingPanel>
      {room.bull ? (
        <BullChoice bull={room.bull} room={room} titled />
      ) : !game ? (
        <p className="does-it-count">{noGameText(game, room.testEvening)}</p>
      ) : game.finished ? (
        <>
          <GameResult game={game} as="h2" className="phone-title" />
          {notRight}
          <p className="does-it-count">{noGameText(game, room.testEvening)}</p>
        </>
      ) : (
        <>
          {/* The line has no gap above it: the buttons have to stay on a small screen. */}
          <div>
            {/* What somebody fixes stands in its place, so that nothing moves. */}
            <h2 className="remote-name" data-testid="camera-player" id="camera-says" tabIndex={-1}>
              {says ? says.status : (fix.onCamera?.status ?? `${players[game.currentPlayer]} to throw`)}
            </h2>
            {says && (
              <p className="does-it-count" role="status">
                {says.line}
              </p>
            )}
            <p className="k-sr" role="status">
              {!away && fix.onCamera && `${fix.onCamera.status}. ${fix.onCamera.line}`}
            </p>
          </div>
          {scoring}
        </>
      )}
      <TrainingSwitch training={training} room={room} tapping />
      <CameraLogPanel log={log} training={training} available={false} />
    </main>
  );
}
