import type { Member } from "@knurl/protocol";
import {
  playerStats,
  turnDarts,
  rematchConfig,
  type Dart,
  type EnteredVisit,
  type GameState,
  type TurnSummary,
} from "@knurl/rules";
import { Banner, Board, Button, DartSlots, Legs, spokenSegment, type BoardSelection } from "@knurl/ui";
import { Undo2 } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type FormEvent } from "react";
import { Link } from "wouter";
import { PhoneBar, remoteTestText } from "../components/Bars";
import { FixRow } from "../components/FixRow";
import { NotRight } from "../components/NotRight";
import { PlayerScore } from "../components/PlayerScore";
import { GameSetup } from "../components/GameSetup";
import { LastVisit, lastVisitOf } from "../components/LastVisit";
import { OnlyThrows } from "../components/OnlyThrows";
import { BoardChoice } from "../components/BoardChoice";
import { boardQuestion } from "../components/BoardQuestionBox";
import { isFinal, RoomUnavailable } from "../components/RoomUnavailable";
import { Seg } from "../components/Seg";
import { throwsForBull } from "../bullTexts";
import { TakeOut } from "../components/TakeOut";
import { BullChoice } from "../components/ThrowForBull";
import { TotalPad } from "../components/TotalPad";
import { IsIn, TwoHomesLink } from "../components/TwoHomesLink";
import { computersTurn, remoteSays } from "../computersTurn";
import { cut } from "../askFirst";
import { canShow } from "../boardTexts";
import { dartMissing, peopleFinish, useAfter } from "../counting";
import { isElsewhere } from "../elsewhere";
import {
  follows,
  isOwn,
  letInBy,
  LONG_OFFLINE_MS,
  OFFLINE_MS,
  otherHome,
  remoteElsewhere,
  upNextElsewhere,
} from "../homes";
import { useSetupHomes } from "../useSetupHomes";
import { useNotHere } from "../useNotHere";
import { useWhoWaits } from "../useWhoWaits";
import { NEWS_WAITS_MS, useHomesNews } from "../homesNews";
import { tapOnRemote, useNoneCounts } from "../notCounting";
import { LOST_IN_GAME_MS, useShownCameras } from "../lobbyDevices";
import { currentTurn, gameLabel, oneDecimal, scoreOf, slotsFor, turnAt, visitTotal } from "../format";
import { aimFor, clockProgress, isPractice, practiceResult, remoteNote, scoreBox, targetSaid } from "../practice";
import { hasList, listText } from "../practiceList";
import { countQueued, expectFrom, listQueued, withPending } from "../pending";
import { parseTypedDart } from "../typedDart";
import { removed, type DartRef, type Fixed, type PutBack } from "../fixDart";
import { useFixDart } from "../useFixDart";
import { useMedia } from "../useMedia";
import { takenBack, type TakenBack } from "../undo";
import { UNDO, useRoom } from "../useRoom";
import { GameResult } from "../components/GameResult";
import { gamesPath } from "../routes";

/** "Bust." or "Scored 100." for a visit entered as its total. */
const spokenTotal = (t: TurnSummary) => (t.bust ? "Bust." : `Scored ${t.entered!.total}.`);

/** What the remote announces to screen readers after each change: the last dart, and the result. */
function liveText(game: GameState): string {
  const players = game.log.config.players;
  const turn = currentTurn(game);
  const last = turn.darts.at(-1);
  const score = scoreOf(game, game.currentPlayer);
  const dart = turn.entered
    ? spokenTotal(turn)
    : last
      ? `Dart ${turn.darts.length}, ${spokenSegment(last.segment)}${turn.bust ? ", bust" : ""}.`
      : "";
  if (game.finished)
    return `${dart} ${isPractice(game) ? practiceResult(game) : `${players[game.winner!]} wins`}.`.trim();
  if (game.legWinner !== null) return `${dart} ${players[game.legWinner]} wins leg ${game.leg + 1}.`;
  if (!last && !turn.entered) {
    // After an entered visit the next player is up at once: say what it scored first.
    const prev = game.previousTurn;
    const said =
      prev?.entered && prev.turn === game.turnIndex - 1 ? `${players[prev.player]}: ${spokenTotal(prev)} ` : "";
    return `${said}${players[game.currentPlayer]} to throw.`;
  }
  const aim = isPractice(game) ? aimFor(game, game.currentPlayer) : null;
  const rest =
    game.kind === "x01"
      ? `${score} left.`
      : isPractice(game)
        ? game.kind === "clock"
          ? `${aim ? `Aim ${aim}. ` : ""}${clockProgress(game, game.currentPlayer)}.`
          : game.kind === "checkout"
            ? `${game.left} to finish.${aim ? ` Checkout ${aim}.` : ""}`
            : game.kind === "doubles"
              ? `${score} hit.${aim ? ` Aim ${aim}.` : ""}`
              : game.kind === "scoring"
                ? `${score} points.${aim ? ` Aim ${targetSaid(game, game.rounds[game.currentPlayer]!.length - 1)}.` : ""}`
                : `${score} points.${aim ? ` Aim ${aim}.` : ""}`
        : `${score} points.`;
  const checkout =
    game.kind === "x01" && game.checkout ? ` Checkout ${game.checkout.map(spokenSegment).join(", ")}.` : "";
  return `${dart} ${rest}${checkout}`;
}

type Input = "darts" | "total";
const INPUT_KEY = "knurl.remoteInput";

function savedInput(): Input {
  try {
    return localStorage.getItem(INPUT_KEY) === "total" ? "total" : "darts";
  } catch {
    return "darts";
  }
}

/** Tapping cameras have no status: they don't score by themselves. */
function testEnded(members: Member[]): string {
  const cameras = members.filter((m) => m.role === "camera" && m.camera).length;
  const again = ["", " The camera scores again."][cameras] ?? " The cameras score again.";
  return `The test evening has ended.${again}`;
}

/** As in app.css. */
const LAST_VISIT_HIDDEN = "(max-height: 680px)";

/** A tap this soon after the last visit left the slots was meant for the dart that stood there. */
const LEFT_MS = 700;

/** `last`: these are the darts of the last visit. The next player's first dart can take their place just before a tap. */
function TurnSlots({ last, onSlotClick, ...slots }: { last: boolean } & ComponentProps<typeof DartSlots>) {
  const left = useRef(-Infinity);
  useLayoutEffect(() => {
    if (last) return () => void (left.current = performance.now());
  }, [last]);
  const click = (index: number) => {
    if (last || performance.now() - left.current >= LEFT_MS) onSlotClick?.(index);
  };
  return <DartSlots {...slots} {...(onSlotClick && { onSlotClick: click })} />;
}

interface SlotRef extends DartRef {
  /** Of the last visit, in the place of the next player's darts: it stays there until it is corrected. */
  stays: boolean;
}

/** What to say about it. */
function tookBack(game: string, players: readonly string[], back: TakenBack): Fixed {
  if (back.what === "next") return { text: `Back to ${players[back.player]}'s turn` };
  if (back.what === "dart") return removed(game, back.turn);
  const { player, bust, entered } = back.turn;
  return { text: `Removed ${players[player]}'s ${bust ? "bust" : entered!.total}` };
}

export function Remote({ code }: { code: string }) {
  const { news, observer } = useHomesNews(NEWS_WAITS_MS);
  const room = useRoom(code, "remote", observer);
  const { snapshot, send } = room;
  // What the phone shows: the server's game plus the throws and Nexts still on their way. On a slow
  // network that is what makes a tap right after Next count, and offline it is what keeps scoring going.
  const view = useMemo(
    () =>
      snapshot
        ? withPending(
            snapshot,
            room.pending.map((e) => e.command),
            room.board,
          )
        : null,
    [snapshot, room.pending, room.board],
  );
  const game = view?.game ?? null;
  const elsewhere = game !== null && isElsewhere(game, room.board);
  const other = otherHome(room);
  const by = letInBy(room);
  const gone = other !== null && !other.isThere ? `${other.board}` : null;
  const offlineFor = [useAfter(gone, OFFLINE_MS), useAfter(gone, LONG_OFFLINE_MS)];
  const homes = useSetupHomes(room, offlineFor[0]!);
  const alone = useNotHere(other, room.board, offlineFor[0]!);
  const waits = useWhoWaits(room.waiting, game);
  /** The last turn here has a dart that is probably wrong, and the other home is up already. */
  const check = elsewhere && room.fourthDart !== null && turnAt(game, room.fourthDart) ? room.fourthDart : null;
  const shownCameras = useShownCameras(room.members, LOST_IN_GAME_MS);
  const counts = snapshot && game && !game.finished && !elsewhere && !room.testEvening;
  const none = useNoneCounts(room.members, shownCameras, counts ? { game: snapshot.id, turn: game.turnIndex } : null);
  // Two-tap correction: tap a dart slot, then what it was: in the row below the board, or on the board.
  const fix = useFixDart<SlotRef>(room, game, false, check);
  const { selected } = fix;
  /** Somebody pressed Back to setup here. */
  const [wentBack, setWentBack] = useState(false);
  if (wentBack && game) setWentBack(false);
  /** Somebody looks at the last visit where it has no place of its own: what the game was then. The next dart ends that. */
  const [lookedBack, setLookedBack] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    text: string;
    putBack?: PutBack;
    /** Stays longer: news the player must not miss. */
    long?: boolean;
  } | null>(null);
  const [toastHeld, setToastHeld] = useState(false);
  /** Without a board, only to see the score. */
  const [watches, setWatches] = useState(false);
  const lastVisitHidden = useMedia(LAST_VISIT_HIDDEN);
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState(false);
  const [typedOpen, setTypedOpen] = useState(false);
  // Dart by dart on the board, or the whole visit as one number (X01). Remembered per phone.
  const [input, setInputState] = useState<Input>(savedInput);
  // Why the Total pad refused the last total; shown where the hint goes.
  const [totalProblem, setTotalProblem] = useState<string | null>(null);
  const setInput = (next: Input) => {
    setInputState(next);
    setTotalProblem(null);
    try {
      localStorage.setItem(INPUT_KEY, next);
    } catch {
      // Private mode: the choice lasts until the page is closed.
    }
  };
  const [seenFixed, setSeenFixed] = useState(fix.fixed);
  if (fix.fixed !== seenFixed) {
    setSeenFixed(fix.fixed);
    // Somebody is at the next dart already.
    if (!selected) setToast(fix.fixed);
  }
  // Otherwise people would go on entering darts that the camera counts too. Until the next game starts.
  const [test, setTest] = useState({ on: room.testEvening, ended: false, game: snapshot?.id });
  if (room.testEvening !== test.on) {
    // With a game open there is no place for the banner.
    const playing = game !== null && !game.finished;
    setTest({ on: room.testEvening, ended: test.on && !playing, game: snapshot?.id });
    if (test.on && playing) setToast({ text: testEnded(room.members), long: true });
  } else if (test.ended && snapshot && snapshot.id !== test.game) setTest({ ...test, ended: false });
  const [seenNews, setSeenNews] = useState(news);
  // After somebody has fixed a dart here, and has read what that did.
  if (news !== seenNews && !selected && !(toast && toast === fix.fixed)) {
    setSeenNews(news);
    if (news) setToast({ text: news.text, long: true });
  }
  const [seenUndos, setSeenUndos] = useState(room.undosRefused);
  if (room.undosRefused !== seenUndos) {
    setSeenUndos(room.undosRefused);
    setToast({ text: "Not undone. The score changed just now.", long: true });
  }
  // Commands the server refused (another device moved the game on first): say which, and why.
  const [seenDropped, setSeenDropped] = useState(room.dropped);
  if (room.dropped !== seenDropped) {
    setSeenDropped(room.dropped);
    if (room.dropped) {
      fix.cancel();
      setToast({ text: `Not added: ${listQueued(room.dropped.commands)}. ${room.dropped.message}.`, long: true });
    }
  }

  useEffect(() => {
    // Paused while the toast is hovered or focused, so there is time to reach Put back.
    if (!toast || toastHeld) return;
    const t = setTimeout(() => setToast(null), toast.long ? 10_000 : 5000);
    return () => clearTimeout(t);
  }, [toast, toastHeld]);

  if (isFinal(room.status)) {
    const waiting = room.pending.length > 0 ? countQueued(room.pending.map((e) => e.command)) : undefined;
    return <RoomUnavailable code={code} status={room.status} move={room.move} role="remote" waiting={waiting} />;
  }
  const isNowhere = room.boards !== null && room.board === undefined;
  if (isNowhere && !(watches && game && !game.finished))
    return (
      <BoardChoice
        {...{ code, room }}
        role="remote"
        onWatch={game && !game.finished ? () => setWatches(true) : undefined}
      />
    );
  const asked = boardQuestion(room);
  const question = asked && canShow(asked.question, game, room.board) ? asked.box : null;
  const connected = room.status === "open";
  // Offline after having joined: taps are kept and sent once the connection is back.
  const offline = room.status === "reconnecting" && snapshot !== null;
  // A full queue takes no more darts (never dropping any): the phone waits until some have been sent.
  const canScore = (connected || offline) && !room.queueFull;
  const live = !game
    ? ""
    : elsewhere && other && game.legWinner === null
      ? `${game.log.config.players[game.currentPlayer]} is throwing at ${other.name}.`
      : `${game.log.config.boards && !game.finished && turnDarts(currentTurn(game)) === 0 ? "You're up. " : ""}${liveText(game)}`;
  // One live region outside both layouts, so the switch to the win screen keeps it and its news is read.
  const region = (
    <p className="k-sr" aria-live="polite">
      {live}
    </p>
  );

  if (room.bull)
    return (
      <main className="phone">
        <PhoneBar code={code} room={room} />
        {question}
        <BullChoice bull={room.bull} room={room} titled {...(by === null && { onSetup: () => setWentBack(true) })} />
      </main>
    );

  if (!game || game.finished) {
    const back = game && takenBack(game, false, snapshot!.legs, room.board);
    const undoLast = back && {
      back,
      press: () => {
        // It takes the place of the answers.
        if (fix.isSettling()) return;
        setToast(tookBack(snapshot!.id, game.log.config.players, back));
        fix.settle();
        send({ type: "undo", id: UNDO, seen: expectFrom(snapshot!.id, game) });
      },
    };
    return (
      <>
        {region}
        <main className="phone">
          <PhoneBar code={code} room={room} />
          {question}
          {waits !== null && <IsIn code={code} name={waits} />}
          {(room.testEvening || test.ended) && (
            <Banner tone="info">
              {room.testEvening ? remoteTestText(room.members).banner : testEnded(room.members)}
            </Banner>
          )}
          {game?.finished && (
            <section className="stack" aria-label="Result">
              <GameResult game={game} as="h2" className="phone-title" />
              {hasList(game) ? (
                <p className="muted" data-testid="list-text">
                  {listText(game)}
                </p>
              ) : (
                <p className="muted">
                  {playerStats(game)
                    .map((s) =>
                      game.kind === "x01"
                        ? `${s.name} ${oneDecimal(s.threeDartAverage)} avg`
                        : game.kind === "cricket"
                          ? `${s.name} ${s.marksPerRound.toFixed(2)} MPR`
                          : game.kind === "scoring"
                            ? `${s.name} ${s.points}`
                            : `${s.name} ${s.marks} of ${s.darts} darts hit`,
                    )
                    .join(" · ")}
                  . The full stats are on the scoreboard.
                </p>
              )}
              {by === null && (
                <>
                  <Button
                    variant="primary"
                    size="lg"
                    block
                    disabled={!connected}
                    onClick={() =>
                      send({
                        type: "game.start",
                        config: rematchConfig(game.log.config),
                        ...follows(room.boards, snapshot),
                      })
                    }
                  >
                    Rematch
                  </Button>
                  {game.log.config.players.length > 1 && (
                    <p className="muted">
                      {game.kind === "doubles"
                        ? "New doubles"
                        : game.kind === "checkout" && game.game === "checkouts"
                          ? "New finishes"
                          : "Same game"}
                      ,{" "}
                      {throwsForBull(game.log.config)
                        ? "and you throw for the bull first"
                        : `${game.log.config.players[1]!} throws first`}
                      . Or set up a new one below.
                    </p>
                  )}
                </>
              )}
              <NotRight
                game={game}
                fix={fix}
                says={toast && toast === fix.fixed ? toast.text : null}
                connected={connected}
                onChoose={(index) => {
                  setToast(null);
                  fix.choose({ turn: game.turnIndex, index, game: snapshot!.id, stays: false });
                }}
                undo={undoLast}
              />
            </section>
          )}
          {by === null && alone !== null && <p className="setup-note">{alone}</p>}
          {by === null ? (
            <GameSetup
              key={snapshot?.id ?? JSON.stringify(room.setup)}
              previous={game?.log.config ?? room.setup ?? undefined}
              again={room.setup ? (wentBack ? "here" : "elsewhere") : undefined}
              onStart={(c) => send(c.type === "game.start" ? { ...c, ...follows(room.boards, snapshot) } : c)}
              disabled={!connected}
              code={code}
              primary={!game?.finished}
              homes={homes}
            />
          ) : (
            <OnlyThrows by={by} setup />
          )}
          <Link href={gamesPath(code)} className="link-more">
            Past games in this room
          </Link>
          <TwoHomesLink code={code} role="remote" room={room} />
        </main>
      </>
    );
  }

  const players = game.log.config.players;
  const current = currentTurn(game);
  const box = game.kind === "scoring" ? scoreBox(game, game.currentPlayer) : null;
  const previous = lastVisitOf(game, room.board);
  const lastDart = current.darts.at(-1);
  const computer = computersTurn(game, room.waitsForDarts);
  // On a test evening every dart counts: a total doesn't say where they landed. The choice itself is kept for later.
  const totalMode = game.kind === "x01" && input === "total" && !room.testEvening;

  // Until the next visit has a dart: the last one is right above, and a tap on a dart corrects it.
  const lastHadFourth =
    previous !== undefined &&
    room.fourthDart === previous.turn &&
    (computer !== null || elsewhere || (!lastDart && !current.entered && !game.turnClosed));
  // Not once something was tapped here that is still on its way: that answers it.
  const asksOut = room.dartsOut === game.turnIndex && room.pending.length === 0;
  const finish =
    !room.testEvening &&
    !elsewhere &&
    game.legWinner === null &&
    peopleFinish(room.members, shownCameras, game.turnIndex)
      ? tapOnRemote(1, totalMode)
      : none && !game.turnClosed && computer === null && !elsewhere && tapOnRemote(current.darts.length, totalMode);
  // There is no board to tap on in Total mode.
  const missing =
    !room.testEvening &&
    !totalMode &&
    !elsewhere &&
    !game.turnClosed &&
    room.pending.length === 0 &&
    dartMissing(room.members, shownCameras, game.turnIndex, current.darts.length);
  const hadFourth = !totalMode && ((room.fourthDart === game.turnIndex && !asksOut) || lastHadFourth);
  // Where the row with the last visit is hidden, its darts stand in the slots that the next player doesn't need yet, or
  // when somebody asks for them.
  const picked = selected?.stays ? turnAt(game, selected.turn) : undefined;
  // The computer's darts come by themselves, one after the other.
  const thrown = computer ? "computer" : `${current.darts.length} ${current.entered !== undefined}`;
  const moment = `${snapshot!.id} ${game.turnIndex} ${thrown}`;
  // After a fourth dart it is there by itself, and the board goes on for the next player.
  const looksBack = lookedBack === moment && connected && lastVisitHidden && !totalMode && !lastHadFourth;
  const inSlots =
    (lastVisitHidden && !totalMode && (picked ?? (lastHadFourth || looksBack ? previous : null))) || current;
  const lastIsShown = inSlots.turn !== game.turnIndex;

  const at = () => expectFrom(snapshot!.id, game);
  /** False when it asks something first, or does nothing. Null: it was never a dart. */
  const answer = (dart: Dart | null): boolean => {
    setToast(null);
    const done = fix.answer(dart);
    if (done) setLookedBack(null);
    // The row that had the focus goes.
    if (done) document.getElementById("remote-status")?.focus({ preventScroll: true });
    return done;
  };
  const enter = (dart: Dart): boolean => {
    if (selected) return answer(dart);
    // The second half of a double tap: the first one already did it.
    if (fix.isSettling()) return false;
    setToast(null);
    room.queue({ type: "throw", dart }, at());
    return true;
  };
  const onBoard = (s: BoardSelection) => enter({ segment: s.segment, x: s.x, y: s.y });
  const undo = () => {
    if (fix.isSettling()) return;
    fix.cancel();
    if (!connected) {
      // Offline, Undo takes back what has not been sent yet.
      const taken = room.unqueueLast();
      const visit =
        taken?.type === "takeout" && totalMode && room.pending.at(-2)?.command.type === "visit"
          ? room.unqueueLast()
          : null;
      if (taken) setToast({ text: `Took back ${listQueued(visit ? [visit, taken] : [taken])} (not sent yet)` });
      return;
    }
    const back = takenBack(game, totalMode, snapshot!.legs, room.board);
    if (back) setToast(tookBack(snapshot!.id, players, back));
    // An entered visit is followed at once by its Next: one press takes back both.
    const command = { type: "undo", id: UNDO, seen: at() } as const;
    if (back?.what === "total" && back.withNext) send(command);
    send(command);
  };
  const next = () => {
    if (fix.isSettling()) return;
    fix.cancel();
    setToast(null);
    room.queue({ type: "takeout" }, at());
  };
  const enterTotal = (visit: EnteredVisit) => {
    fix.cancel();
    const name = players[game.currentPlayer];
    const checkout = !visit.bust && game.kind === "x01" && visit.total === game.remaining[game.currentPlayer];
    room.queue({ type: "visit", visit }, at());
    // Like after three darts, the next player is up: only a leg won waits for Next leg.
    if (!checkout) room.queue({ type: "takeout" }, { game: snapshot!.id, turn: game.turnIndex, darts: visit.darts });
    setToast({ text: visit.bust ? `${name}: bust` : `${name}: ${visit.total}` });
  };
  const submitTyped = (e: FormEvent) => {
    e.preventDefault();
    const segment = parseTypedDart(typed);
    if (!segment) return setTypedError(true);
    setTypedError(false);
    if (enter({ segment })) setTyped("");
  };
  const select = (turn: number) => (index: number) => {
    // What the last one became, or the place for the question about this one.
    setToast(null);
    fix.choose({ turn, index, game: snapshot!.id, stays: hadFourth || looksBack });
  };

  // The board takes taps while a dart can go in: during a visit (also offline), or to correct a dart.
  const corrects = selected !== null && connected;
  // Nobody throws for the computer. And with somebody else's darts in the slots, a tap on the board looks like one for
  // those. But a dart of the last visit can be corrected.
  const canEnter = canScore && ((!computer && !elsewhere && !looksBack) || corrects);
  const boardActive = canEnter && (!game.turnClosed || corrects);
  const lastQueued = room.pending.at(-1);
  // In a match between two homes nothing of the other one.
  const hasUndo = !game.log.config.boards || takenBack(game, totalMode, snapshot!.legs, room.board) !== null;
  const canUndo = connected ? hasUndo : lastQueued !== undefined && !lastQueued.sent;
  const waitingCount = room.pending.length;
  const marked = (turn: TurnSummary, compact = false) =>
    slotsFor(turn, game.kind, compact).map((s, i) =>
      s && view!.waiting(turn.turn, i) ? { ...s, note: "Waiting" } : s,
    );
  const markedTotal = (turn: TurnSummary) => {
    const t = visitTotal(turn);
    return t && view!.waiting(turn.turn, 0) ? { ...t, note: "Waiting" } : t;
  };
  const back = toast?.putBack;
  const canPutBack = fix.canPutBack(back);
  // While the pad shows, it holds Undo, and the next player comes by itself after Enter: no Next button
  // to tap by mistake (it would record no score). "No score" is a 0.
  // Off while the computer throws, unless people have to press something.
  const padShown =
    totalMode &&
    !selected &&
    (computer ? computer === "throws" : elsewhere ? game.legWinner === null : !game.turnClosed && !lastDart);
  const nextElsewhere = upNextElsewhere(game, room.board);
  /** In a match between two homes a full turn goes over by itself, or waits when somebody took it back. */
  const goesOver =
    game.turnClosed && nextElsewhere !== null
      ? room.waitsForNext === game.turnIndex
        ? "Is this turn right? Then press Next player."
        : `${cut(nextElsewhere)} is up next.`
      : null;
  const elsewhereSays =
    elsewhere && game.legWinner === null
      ? remoteElsewhere({
          ...{ game, other, held: room.held, fourth: check !== null && !totalMode },
          offline: offlineFor[1] ? "long" : offlineFor[0] ? "short" : null,
        })
      : null;

  return (
    <>
      {region}
      {/* The board shrinks to fit one screen; the Total pad doesn't, so that page scrolls when it must. */}
      <main className={totalMode ? "phone phone--total" : "phone phone--fill"}>
        <PhoneBar
          code={code}
          room={room}
          offline="Connection lost. Keep scoring: your taps are kept and sent when it is back."
          offlineLine={`Offline · ${waitingCount === 0 ? "nothing" : waitingCount} waiting`}
          context={
            room.testEvening
              ? "Test evening"
              : `${gameLabel(game.log.config).split(" · ")[0]}${game.legsToWin > 1 ? ` · Leg ${game.leg + 1}` : ""}`
          }
        />
        {question}
        {isNowhere && <Button onClick={() => setWatches(false)}>Choose a board</Button>}
        <div className="remote-head" data-testid="remote-player">
          <div>
            <div className="remote-name row">
              <span className="remote-name__text">{players[game.currentPlayer]}</span>
              {game.legsToWin > 1 && (
                <span style={{ fontSize: "var(--k-text-sm)" }}>
                  <Legs won={game.legsWon[game.currentPlayer]!} of={game.legsToWin} />
                </span>
              )}
            </div>
            <PlayerScore game={game} />
          </div>
          {game.kind === "x01" && game.checkout && (
            <div className="remote-checkout">
              <span className="label">Checkout</span>
              <b>{game.checkout.join(" ")}</b>
            </div>
          )}
          {game.kind === "bobs27" && aimFor(game, game.currentPlayer) && !game.turnClosed && (
            <div className="remote-checkout">
              <span className="label">Aim</span>
              <b data-testid="aim">{aimFor(game, game.currentPlayer)}</b>
            </div>
          )}
          {/* Always there, as with the finishes below. */}
          {box && (
            <div className="remote-checkout remote-checkout--ink">
              <span className="label">{box.label}</span>
              <b data-testid="score-box">{box.value ?? "–"}</b>
            </div>
          )}
          {/* Always there, so the header's height (and the board under it) doesn't change between finishes. */}
          {game.kind === "checkout" && (
            <div className={`remote-checkout${game.route && !game.turnClosed ? "" : " is-empty"}`}>
              <span className="label">Checkout</span>
              {game.route && !game.turnClosed ? (
                <b data-testid="aim">{game.route.join(" ")}</b>
              ) : (
                <b aria-hidden="true">–</b>
              )}
            </div>
          )}
        </div>
        {/* Practice progress on its own line: it never shares the header row with the name and the route. */}
        {isPractice(game) && (
          <p
            // Its line is longer than the others.
            className={`remote-progress${game.kind === "checkout" && game.game === "121" ? " is-long" : ""}`}
            data-testid="remote-progress"
          >
            <span className="remote-progress__long">{remoteNote(game, game.currentPlayer)}</span>
            {/* Only one of the two is there, also for a screen reader. */}
            <span className="remote-progress__short">{remoteNote(game, game.currentPlayer, true)}</span>
          </p>
        )}
        {game.kind === "x01" && !room.testEvening && (
          <Seg
            label="Score by"
            hideLabel
            value={input}
            options={[
              { value: "darts", label: "Darts" },
              { value: "total", label: "Total" },
            ]}
            onChange={(v) => {
              fix.cancel();
              setInput(v);
            }}
          />
        )}
        {/* In Total mode the visit's slots only matter once it has darts or a total. Those of the computer would push the pad
            down, and back again. */}
        {(!totalMode || ((lastDart || current.entered) && computer !== "throws" && !elsewhere)) && (
          <TurnSlots
            last={lastIsShown}
            darts={marked(inSlots)}
            total={markedTotal(inSlots)}
            current={game.turnClosed || lastIsShown || elsewhere ? undefined : current.darts.length}
            selected={selected?.turn === inSlots.turn ? selected.index : undefined}
            onSlotClick={
              !connected || (computer && inSlots === current)
                ? undefined
                : isOwn(game, inSlots, room.board)
                  ? select(inSlots.turn)
                  : () => other && setToast({ text: `Only ${other.name} can change this dart. Ask them to fix it.` })
            }
            label={lastIsShown ? `Last visit, ${players[inSlots.player]}` : "This visit"}
          />
        )}
        {/* Always the same height, so the board never moves under a thumb between darts. */}
        <LastVisit
          game={game}
          visit={previous}
          darts={previous ? marked(previous, true) : []}
          total={previous && markedTotal(previous)}
          selected={previous && selected?.turn === previous.turn ? selected.index : undefined}
          onSlotClick={previous && connected ? select(previous.turn) : undefined}
        />
        {/* One fixed slot for the hint or the undo toast: neither ever covers the board or the actions. */}
        <div className="remote-status" role="status" aria-live="polite" id="remote-status" tabIndex={-1}>
          {totalMode && totalProblem ? (
            <p className="remote-hint is-problem" role="alert" data-testid="total-problem">
              {totalProblem}
            </p>
          ) : toast ? (
            <div
              className="k-toast"
              onMouseEnter={() => setToastHeld(true)}
              onMouseLeave={() => setToastHeld(false)}
              onFocus={() => setToastHeld(true)}
              onBlur={() => setToastHeld(false)}
            >
              <span>{toast.text}</span>
              {canPutBack && (
                <button
                  type="button"
                  onClick={() => {
                    setToast(null);
                    setToastHeld(false);
                    if (back.again) room.queue({ type: "throw", dart: back.dart }, at());
                    else fix.putBack(back);
                    document.getElementById("remote-undo")?.focus();
                  }}
                >
                  Put back
                </button>
              )}
            </div>
          ) : (
            <p
              className={`remote-hint${selected ? " is-correcting" : offline || room.queueFull ? " is-problem" : finish || hadFourth || missing || looksBack || goesOver || elsewhereSays?.isNews || (asksOut && !game.turnClosed) ? " is-news" : ""}`}
              data-testid="remote-hint"
            >
              {room.queueFull
                ? `Too many darts waiting (${countQueued(room.pending.map((e) => e.command))}). Reconnect to send them, then carry on`
                : offline
                  ? // The bar says "Offline" and how many are waiting, so one short line here.
                    elsewhere
                    ? "The other board is up once you're back online."
                    : computer
                      ? "The computer's darts show once you're back online"
                      : "Kept, and sent once you're back online"
                  : !connected
                    ? "Tapping is paused until the connection is back"
                    : selected
                      ? (fix.question ??
                        `What was dart ${selected.index + 1}? Press it below${totalMode ? "" : ", or tap the board"}. Tap the dart again to cancel.`)
                      : looksBack
                        ? `${players[inSlots.player]}'s last visit. Tap the wrong dart, or Last visit to go back.`
                        : elsewhereSays !== null
                          ? elsewhereSays.text
                          : finish
                            ? finish
                            : asksOut && !game.turnClosed
                              ? "Darts out? Press Next player. If not, throw on."
                              : missing
                                ? "The camera may have missed a dart. Not in the score? Tap where it landed."
                                : hadFourth
                                  ? `${lastHadFourth ? `${players[previous.player]}'s darts: the cameras saw a 4th.` : "The cameras saw a 4th dart."} Tap a wrong one to fix it.`
                                  : computer && computer !== "won"
                                    ? remoteSays(computer, players.length)
                                    : game.legWinner !== null
                                      ? `${players[game.legWinner]} wins leg ${game.leg + 1}. Start the next leg when ready`
                                      : goesOver !== null
                                        ? `${current.bust ? "Bust. " : ""}${goesOver}`
                                        : current.bust
                                          ? "Bust. Darts out, then Next player"
                                          : game.turnClosed
                                            ? game.kind === "checkout" && current.darts.at(-1)?.marks
                                              ? "Checked out. Darts out, then Next player"
                                              : game.kind === "scoring" && game.rounds[current.player]!.at(-1)!.halved
                                                ? "Halved. Darts out, then Next player"
                                                : "Visit done. Darts out, then Next player"
                                            : totalMode
                                              ? lastDart
                                                ? "This visit has darts: finish it on the board (Darts)"
                                                : "Enter the visit's score"
                                              : room.testEvening
                                                ? remoteTestText(room.members).hint
                                                : "Tap where the dart landed"}
            </p>
          )}
        </div>
        {totalMode ? (
          <div className="remote-board remote-board--total">
            {padShown && game.kind === "x01" && (
              <TotalPad
                game={game}
                disabled={!canEnter}
                onVisit={enterTotal}
                onProblem={setTotalProblem}
                onUndo={undo}
                canUndo={canUndo}
              />
            )}
          </div>
        ) : (
          <div className="remote-board" aria-disabled={!boardActive}>
            <Board
              onSelect={boardActive ? onBoard : undefined}
              quiet={!boardActive}
              hit={lastDart && !selected ? [lastDart.segment] : []}
              marks={current.darts.map((d, i) => ({ segment: d.segment, label: String(i + 1) }))}
              label={
                selected
                  ? `Dartboard. Tap where dart ${selected.index + 1} landed.`
                  : "Dartboard. Tap where the dart landed."
              }
            />
          </div>
        )}
        {/* While the pad shows, its own Undo replaces this row (and there is no Next: see padShown). */}
        {selected ? (
          <FixRow answers={fix.answers} disabled={!connected} onAnswer={answer} />
        ) : padShown ? null : (
          <div className={`remote-actions${totalMode ? " remote-actions--total" : ""}`}>
            <Button id="remote-undo" onClick={undo} disabled={!canUndo}>
              <Undo2 aria-hidden="true" /> Undo
            </Button>
            {!totalMode && (
              <Button onClick={() => enter({ segment: "MISS" })} disabled={!canEnter || goesOver !== null}>
                Miss
              </Button>
            )}
            <Button
              variant={elsewhereSays ? "secondary" : "primary"}
              onClick={next}
              disabled={
                !canScore ||
                (computer !== null && computer !== "waits" && computer !== "won") ||
                (elsewhere && (game.legWinner === null || room.board === undefined))
              }
            >
              {game.legWinner !== null ? "Next leg" : "Next player"}
            </Button>
          </div>
        )}
        <div className="remote-more">
          <details hidden={totalMode} open={typedOpen} onToggle={(e) => setTypedOpen(e.currentTarget.open)}>
            <summary className="label">Type a dart</summary>
            <form className="typed" onSubmit={submitTyped}>
              <input
                className="input"
                aria-label="Type a dart"
                aria-invalid={typedError}
                aria-describedby="typed-help"
                placeholder="Type a dart: T20, D16, 25, 50, M"
                value={typed}
                autoCapitalize="characters"
                autoComplete="off"
                onChange={(e) => {
                  setTyped(e.target.value);
                  setTypedError(false);
                }}
                disabled={!canEnter}
              />
              <Button type="submit" disabled={!canEnter}>
                Enter
              </Button>
            </form>
            <p
              id="typed-help"
              className={typedError ? "label" : "k-sr"}
              style={typedError ? { color: "var(--k-bad)" } : undefined}
            >
              {typedError
                ? "Type a segment like T20, D16, S5, 25, 50 or M."
                : "Segments like T20, D16, S5, 25 for the single bull, 50 for the bull, M for a miss."}
            </p>
          </details>
          {lastVisitHidden && !totalMode && (
            <button
              type="button"
              className="label look-back"
              aria-pressed={lastIsShown}
              disabled={!connected || !previous || previous.entered !== undefined || lastHadFourth}
              onClick={() => {
                setToast(null);
                fix.cancel();
                setLookedBack(looksBack ? null : moment);
              }}
            >
              Last visit
            </button>
          )}
          <details>
            <summary className="label">Game options</summary>
            {other && room.guest && room.board === 1 && (
              <TakeOut
                key={room.guest.id}
                role={room.guest.role}
                name={other.name}
                onOut={() => room.send({ type: "board.guest", guest: room.guest!.id, ours: false })}
              />
            )}
            {by === null ? (
              <Button
                variant="danger"
                onClick={() => {
                  const also = other ? ` It also ends at ${other.name}.` : "";
                  if (confirm(`End this game without a winner?${also}`)) {
                    fix.cancel();
                    send({ type: "game.abandon", ...follows(room.boards, snapshot) });
                  }
                }}
              >
                End game
              </Button>
            ) : (
              <OnlyThrows by={by} />
            )}
          </details>
        </div>
      </main>
    </>
  );
}
