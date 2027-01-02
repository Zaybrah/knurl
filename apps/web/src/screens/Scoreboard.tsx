import type { ServerMessage } from "@knurl/protocol";
import {
  CRICKET_TARGETS,
  playerStats,
  rematchConfig,
  suggestCheckout,
  type CricketState,
  type GameState,
  type X01State,
} from "@knurl/rules";
import { Button, DartSlots, Legs, Score } from "@knurl/ui";
import { Camera, Smartphone, Tv } from "lucide-react";
import {
  Fragment,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Link } from "wouter";
import { useCaller } from "../caller/useCaller";
import { checkPhoneText, DeviceDots, isIdle, lostText, PicturesLine, picturesText, TvBar } from "../components/Bars";
import { CallerToggle } from "../components/CallerToggle";
import { CameraWindow } from "../components/CameraWindow";
import { GameSetup, type SetupHomes } from "../components/GameSetup";
import { JoinQr } from "../components/JoinQr";
import { LOST_IN_GAME_MS, lobbyEntries, useDoubtsTwenty, useShownCameras, type Entry } from "../lobbyDevices";
import { LegWon } from "../components/LegWon";
import { MatchSummary } from "../components/MatchSummary";
import { BullStage } from "../components/ThrowForBull";
import { BoardChoice } from "../components/BoardChoice";
import { boardQuestion } from "../components/BoardQuestionBox";
import { isFinal, RoomUnavailable } from "../components/RoomUnavailable";
import { isInText, PlayWith, TwoHomesLink } from "../components/TwoHomesLink";
import { deniedText } from "../boardTexts";
import { computersTurn, type ComputersTurn } from "../computersTurn";
import { isElsewhere } from "../elsewhere";
import {
  connectedLine,
  follows,
  letInBy,
  OFFLINE_MS,
  otherHome,
  tvElsewhere,
  tvHere,
  upNextElsewhere,
  type TvState,
} from "../homes";
import { useSetupHomes } from "../useSetupHomes";
import { useNotHere } from "../useNotHere";
import { useWhoWaits } from "../useWhoWaits";
import { useHomesNews } from "../homesNews";
import { matchKey } from "../matchKey";
import { expectFrom } from "../pending";
import { dartMissing, peopleFinish, useAfter } from "../counting";
import { CHECK_DARTS, currentTurn, gameLabel, oneDecimal, slotsFor, turnAt, visitTotal } from "../format";
import { asksAboutBoard, tapOnTv, TURN_STAYS_MS, useNoneCounts, useSomeDontCount } from "../notCounting";
import {
  aimFor,
  practiceLabel,
  practiceNote,
  practiceRow,
  practiceValue,
  scoreBox,
  secondLine,
  type PracticeState,
} from "../practice";
import { hasList } from "../practiceList";
import { gamesPath } from "../routes";
import { turnState, matchState } from "../turnState";
import { OnComputer, type OnComputerState } from "../counts/onComputer";
import { cameraPlace, OnScreen } from "../tvCamera/onScreen";
import { useRoom, type RoomConnection } from "../useRoom";
import { useWakeLock } from "../useWakeLock";

export function Scoreboard({ code }: { code: string }) {
  const onComputer = useMemo(() => new OnComputer(code), [code]);
  const computer = useSyncExternalStore(onComputer.subscribe, onComputer.current);
  const [isOpen, setOpen] = useState(false);
  const [playing, setPlaying] = useState(false);
  useEffect(() => () => onComputer.close(), [onComputer]);
  const { on } = computer;
  return (
    <>
      <ScorePage
        {...{ code, onComputer, computer }}
        onPlaying={setPlaying}
        onPanel={() => {
          setOpen(true);
          if (on?.state.is !== "offers") void onComputer.begin();
        }}
      />
      {isOpen && on && (
        <on.trial.CountsPanel
          {...{ counts: on.counts, state: on.state, playing }}
          camera={`/r/${code}/camera`}
          onClose={() => setOpen(false)}
          onStop={() => {
            setOpen(false);
            onComputer.stop();
          }}
        />
      )}
    </>
  );
}

function ScorePage({
  code,
  onComputer,
  computer,
  onPlaying,
  onPanel,
}: {
  code: string;
  /** This computer can look at the pictures of the camera phones here. */
  onComputer: OnComputer;
  computer: OnComputerState;
  onPlaying: (playing: boolean) => void;
  onPanel: () => void;
}) {
  const onScreen = useMemo(() => new OnScreen(), []);
  const { news: homesNews, observer: homesObserver } = useHomesNews();
  const observer = useMemo(
    () => ({
      sent: () => undefined,
      received: (m: ServerMessage) => {
        onScreen.received(m);
        homesObserver.received(m);
        onComputer.received(m);
      },
    }),
    [onScreen, homesObserver, onComputer],
  );
  const room = useRoom(code, "scoreboard", observer);
  // The setup form remembers which game it was opened over ("none" before any game). When another
  // game arrives, started from a phone, the form closes so this screen never abandons it unasked.
  const [setupFor, setSetupFor] = useState<string | null>(null);
  useWakeLock(true);
  /** Without a board, only to show the score. */
  const [watches, setWatches] = useState(false);
  const { game, snapshot, send } = room;
  const elsewhere = game !== null && isElsewhere(game, room.board);
  const other = otherHome(room);
  const by = letInBy(room);
  const gone = useAfter(other !== null && !other.isThere ? `${other.board}` : null, OFFLINE_MS);
  const setupHomes = useSetupHomes(room, gone);
  const alone = useNotHere(other, room.board, gone);
  const waits = useWhoWaits(room.waiting, game);
  // That it came back here is said first.
  const isIn = waits !== null && room.notice === null ? isInText(waits) : undefined;
  const watching = room.members.filter((m) => m.camera?.status === "watching").length;
  const caller = useCaller(snapshot?.id ?? null, game, room.status === "open", watching);
  const shown = useShownCameras(room.members, LOST_IN_GAME_MS);
  const pictures = picturesText(room.members, room.testEvening) !== null;
  const doubts = useDoubtsTwenty(room.members, LOST_IN_GAME_MS);
  const counts = snapshot && game && !game.finished && !elsewhere && !room.testEvening;
  const now = counts ? { game: snapshot.id, turn: game.turnIndex } : null;
  const none = useNoneCounts(room.members, shown, now);
  const some = useSomeDontCount(room.members, shown, now);
  // Where a camera should end it. After a leg there is a button.
  const waitsForEnd =
    counts &&
    game.turnClosed &&
    game.legWinner === null &&
    // It goes over by itself, or waits for a Next.
    upNextElsewhere(game, room.board) === null &&
    computersTurn(game, room.waitsForDarts) === null &&
    room.members.some((m) => m.role === "camera" && !isIdle(m));
  const isStuck = useAfter(waitsForEnd ? `${snapshot.id} ${game.turnIndex}` : null, TURN_STAYS_MS);
  const asksEmpty = now !== null && asksAboutBoard(room.members, shown, now.turn);
  const checkPhone = checkPhoneText(room.members, doubts, asksEmpty, room.testEvening);
  const lost = none || some || checkPhone !== null || lostText(room.members, shown, room.testEvening) !== null;
  const gameId = snapshot?.id ?? "none";
  const setupOpen = setupFor !== null && setupFor === gameId && by === null;
  useEffect(() => onScreen.connected((m) => send(m, true)), [onScreen, send]);
  const isOpen = room.status === "open";
  useEffect(() => onComputer.connected(isOpen ? (m) => send(m, true) : null), [onComputer, isOpen, send]);
  useEffect(() => {
    onScreen.start();
    return () => onScreen.close();
  }, [onScreen]);
  // Only while the score is on the screen: not beside a won leg, the end of a match or the setup of a new one.
  const stage = game && !game.finished && game.legWinner === null && !setupOpen;
  const place = stage ? cameraPlace(game) : null;
  const playing = game && !game.finished && !setupOpen ? gameId : null;
  const hasRoom = game === null || cameraPlace(game) !== null;
  useEffect(() => onPlaying(playing !== null), [onPlaying, playing]);
  const { on } = computer;
  const bar = on && counts ? on.trial.barSays(on.state, lost) : null;
  useEffect(() => onScreen.playing(playing, hasRoom), [onScreen, playing, hasRoom]);
  const camera = useSyncExternalStore(onScreen.subscribe, () => place !== null && onScreen.current().is !== "nothing");
  if (setupFor !== null && setupFor !== gameId) setSetupFor(null);
  if (isFinal(room.status))
    return <RoomUnavailable code={code} status={room.status} move={room.move} role="scoreboard" />;
  const isNowhere = room.boards !== null && room.board === undefined;
  // During a game it shows the score meanwhile.
  if (isNowhere && !watches && (!game || game.finished))
    return <BoardChoice code={code} role="scoreboard" room={room} onWatch={() => setWatches(true)} />;
  const question = boardQuestion(room, true)?.box;
  const start: typeof send = (c) => {
    const also = other ? ` It also ends at ${other.name}.` : "";
    if (game && !game.finished && !confirm(`Start a new game? The game in progress will be abandoned.${also}`)) return;
    setSetupFor(null);
    send(c.type === "game.start" ? { ...c, ...follows(room.boards, snapshot) } : c);
  };

  if (room.bull) {
    const has = (role: string) => room.members.some((m) => m.role === role);
    return (
      <div className="tv">
        <TvBar room={room} news={isIn} question={question}>
          <span data-testid="game-label">{gameLabel(room.bull.config)}</span>
          <span>
            Room <strong>{code}</strong>
          </span>
          <DeviceDots room={room} shown={shown} check={checkPhone} none={false} some={false} />
        </TvBar>
        <BullStage
          bull={room.bull}
          room={room}
          where={has("remote") ? "remote" : has("camera") ? "phone" : "here"}
          onSetup={() => setSetupFor(gameId)}
        />
      </div>
    );
  }
  if (!game || setupOpen) {
    return (
      <Lobby
        homes={setupHomes}
        news={isIn ?? (by === null ? alone : null)}
        code={code}
        room={room}
        setup={setupOpen}
        onSetup={() => setSetupFor(gameId)}
        onCancel={() => setSetupFor(null)}
        onStart={start}
        previous={game?.log.config ?? room.setup ?? undefined}
        question={question}
        onChoose={isNowhere ? () => setWatches(false) : undefined}
        computer={computer}
        onPanel={onPanel}
      />
    );
  }
  const check = room.fourthDart === game.turnIndex;
  const homes = elsewhere
    ? tvElsewhere({
        ...{ other, offline: gone, dartsLeft: room.dartsLeft },
        fourth: room.fourthDart !== null && turnAt(game, room.fourthDart) !== undefined,
      })
    : tvHere(game, room.board, room.waitsForNext);
  const hasRemote = ownDevices(room).members.some((m) => m.role === "remote");
  // Without a press the game doesn't go on, so that comes first.
  const asks =
    (isStuck || room.dartsOut === game.turnIndex) && `Darts out? ${hasRemote ? "Press Next" : "Press it on the phone"}`;
  const finish =
    !room.testEvening && !elsewhere && peopleFinish(room.members, shown, game.turnIndex)
      ? tapOnTv(1, hasRemote)
      : none &&
        !game.turnClosed &&
        computersTurn(game, room.waitsForDarts) === null &&
        tapOnTv(currentTurn(game).darts.length, hasRemote);
  const missing =
    !room.testEvening &&
    !elsewhere &&
    !game.turnClosed &&
    dartMissing(room.members, shown, game.turnIndex, currentTurn(game).darts.length) &&
    "Dart missing? Tap it in";
  // What a camera asks about the turn at the other board is for the people there.
  const news = elsewhere ? null : (isStuck && asks) || finish || asks || (check && CHECK_DARTS) || missing || null;
  return (
    <div className="tv">
      <TvBar room={room} news={homesNews?.text ?? isIn} question={question}>
        {/* What people have to know about the cameras needs its room. */}
        {!(pictures && lost) && (
          <span data-testid="game-label">
            {gameLabel(game.log.config)}
            {!game.finished && (
              <>
                {game.legsToWin > 1 && <span data-testid="leg">{` · Leg ${game.leg + 1}`}</span>}
                {/* The line on the stage counts its finishes or rounds; another number would only crowd the bar. */}
                {!hasList(game) && game.kind !== "scoring" && !pictures && !lost && !other && (
                  <>
                    {" · "}
                    <span data-testid="round">Round {game.round}</span>
                  </>
                )}
              </>
            )}
          </span>
        )}
        <span>
          Room <strong>{code}</strong>
        </span>
        <DeviceDots room={ownDevices(room)} shown={shown} check={checkPhone} none={none} some={some} />
        {bar && (
          <button
            type="button"
            className="device tv-counts"
            onClick={onPanel}
            data-testid="counts-here"
            data-looks={on!.state.looks}
          >
            <span className={`dot${bar.isHere ? " dot--ok" : ""}`} aria-hidden="true" />
            {bar.text}
          </button>
        )}
        {other && (
          <span className={`device${gone ? " device--ink" : ""}`} data-testid="other-home">
            <span className={`dot ${gone ? "dot--hollow" : "dot--ok"}`} aria-hidden="true" />
            {gone ? `${other.name}: offline` : other.name}
          </span>
        )}
        {caller.availability !== "hidden" && (
          <CallerToggle
            settings={caller.settings}
            unavailable={caller.availability === "none"}
            onChange={caller.update}
          />
        )}
      </TvBar>
      {game.finished ? (
        <div style={{ display: "grid", gridTemplateRows: "1fr auto", minHeight: 0 }}>
          <MatchSummary game={game} gameId={gameId} code={code} />
          <div className="row" style={{ paddingBottom: "calc(var(--k-u) * 48)" }}>
            {by === null ? (
              <>
                <Button
                  variant="primary"
                  className="tv-btn"
                  onClick={() => start({ type: "game.start", config: rematchConfig(game.log.config) })}
                >
                  Rematch
                </Button>
                <Button variant="ghost" className="tv-btn" onClick={() => setSetupFor(gameId)}>
                  New game on this screen
                </Button>
                {waits !== null && <PlayWith code={code} name={waits} />}
              </>
            ) : (
              <p className="tv-text">{by} sets up the next game.</p>
            )}
          </div>
        </div>
      ) : game.legWinner !== null ? (
        <LegWon
          game={game}
          check={check}
          // After its own leg nobody has darts to take out, and a TV often has no mouse.
          onPhone={
            computersTurn(game, null) === "won" &&
            !room.members.some((m) => m.role === "remote") &&
            room.members.some((m) => m.role === "camera")
          }
          // Both homes can press it, and then only one counts.
          onNext={() => send({ type: "takeout", ...(room.boards && { expect: expectFrom(gameId, game) }) })}
          boards={room.boards}
        />
      ) : game.kind === "x01" ? (
        <X01Stage
          {...{ game, news, camera, homes }}
          computer={computersTurn(game, room.waitsForDarts)}
          away={elsewhere}
        />
      ) : game.kind === "cricket" ? (
        <CricketStage {...{ game, news, homes }} computer={computersTurn(game, room.waitsForDarts)} away={elsewhere} />
      ) : (
        <PracticeStage game={game} news={news} />
      )}
      <CameraWindow onScreen={onScreen} place={place} />
    </div>
  );
}

function Lobby({
  code,
  room,
  setup,
  onSetup,
  onCancel,
  onStart,
  previous,
  question,
  onChoose,
  homes,
  news,
  computer,
  onPanel,
}: {
  code: string;
  room: RoomConnection;
  computer: OnComputerState;
  /** About letting this computer count. */
  onPanel: () => void;
  homes: SetupHomes | undefined;
  /** In the place of the bar. */
  news: ReactNode;
  setup: boolean;
  onSetup: () => void;
  onCancel: () => void;
  onStart: RoomConnection["send"];
  previous: GameState["log"]["config"] | undefined;
  /** About a device at this board. */
  question: ReactNode;
  /** Given on a screen without a board. */
  onChoose: (() => void) | undefined;
}) {
  const other = otherHome(room);
  const by = letInBy(room);
  // Who scans it is at this board, and nobody is asked anything.
  const key = room.board !== undefined && by === null ? matchKey(code) : undefined;
  const ownKey = key ? { matchKey: key } : {};
  const canStart = by === null && !onChoose;
  // Not on a screen that only watches, and no camera counts on a test evening.
  const mayCount = computer.may && canStart && !room.testEvening;
  const offers = computer.on?.state.is === "offers" ? computer.on.state : null;
  // Its entry is also there before anybody has joined.
  const hasOther = room.boards !== null && room.board !== undefined;
  const others = room.members.filter((m) => m.clientId !== room.clientId && (!hasOther || m.board === room.board));
  const { entries, more } = lobbyEntries(others, useShownCameras(others), room.testEvening);
  if (setup) {
    // In place of the lobby, at TV size, so Start game is on screen without scrolling.
    return (
      <div className="tv">
        <TvBar room={room} news={news} question={question}>
          <span>Room {code}</span>
          <PicturesLine room={room} />
        </TvBar>
        <div className="tv-setup">
          <GameSetup
            onCancel={onCancel}
            key={previous ? "again" : "new"}
            again={room.setup ? "here" : undefined}
            previous={previous}
            onStart={onStart}
            disabled={room.status !== "open"}
            code={code}
            homes={homes}
            aside={
              <div className="setup-join">
                <JoinQr code={code} {...ownKey} />
                <span className="tv-label">
                  Scan to join room <b data-testid="setup-room-code">{code}</b>
                </span>
              </div>
            }
          />
        </div>
      </div>
    );
  }
  return (
    <div className="tv">
      <TvBar room={room} news={news} question={question}>
        <span>Room {code}</span>
        <PicturesLine room={room} />
        {mayCount && (
          <Button className="tv-btn" onClick={onPanel} data-testid="counts-here" data-looks={offers?.looks}>
            {computer.failed
              ? "Couldn't load it. Try again"
              : offers?.number
                ? `Computer ${offers.number}`
                : "Count on this computer"}
          </Button>
        )}
      </TvBar>
      <div className={`tv-lobby${room.twoHomes ? " has-homes" : ""}`}>
        <div>
          {onChoose ? (
            <>
              <h1>This TV only shows the score here.</h1>
              {room.denied?.out && (
                <p className="tv-text">{deniedText(room.denied, room.boards, "scoreboard", true).title}</p>
              )}
              <Button variant="ghost" className="tv-btn" onClick={onChoose}>
                Choose a board
              </Button>
            </>
          ) : by === null ? (
            <>
              <h1>Scan to join</h1>
              <JoinQr code={code} {...ownKey} />
            </>
          ) : (
            <>
              <h1>This TV only shows the score here.</h1>
              <p className="tv-text">
                {by} let it in. To use everything on it, say on another device at your board that it&apos;s yours.
              </p>
            </>
          )}
          {/* Not below the list, which can be long. */}
          <div className="tv-start">
            {canStart && <p className="tv-text">Start a game from a remote,</p>}
            <div className="row">
              {canStart && (
                <Button variant="ghost" className="tv-btn" onClick={onSetup}>
                  or set one up here
                </Button>
              )}
              <Link href={gamesPath(code)} className="tv-text link-more">
                Past games
              </Link>
            </div>
            <TwoHomesLink code={code} role="scoreboard" room={room} className="tv-text" />
          </div>
        </div>
        <div className="stack" style={{ gap: "calc(var(--k-u) * 24)" }}>
          <div>
            <span className="tv-label">Room code</span>
            <div className="tv-code" data-testid="room-code">
              {code}
            </div>
            <p className="tv-text">
              {by === null ? "Or open" : "Open"} <b>{location.host}</b> and type the code.
            </p>
          </div>
          <div className="tv-devices">
            <span className="tv-label" id="in-this-room">
              In this room
              {room.testEvening && <b className="tv-devices__test"> · Test evening: enter every dart on a remote</b>}
            </span>
            <ul
              className="tv-list"
              data-columns={entries.length + (hasOther ? 2 : 1) > ONE_COLUMN ? 2 : 1}
              aria-labelledby="in-this-room"
            >
              <Device
                role="scoreboard"
                title="This screen"
                line={offers?.yes ? "Shows the score, and counts" : "Shows the score"}
              />
              {entries.map(({ key, ...entry }) => (
                <Device key={key} {...entry} />
              ))}
              {more > 0 && <li className="tv-device tv-text">and {more} more</li>}
              {hasOther && (
                <Device
                  role="scoreboard"
                  title={other?.name ?? "The other home"}
                  line={other ? connectedLine(room.members, other.board) : "Hasn't joined yet"}
                />
              )}
            </ul>
            {others.length === 0 && canStart && (
              <p className="tv-text">No phones yet. Scan the code with a phone and choose Remote to keep score.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The other home has an entry of its own. */
const ownDevices = (room: RoomConnection): RoomConnection =>
  room.boards ? { ...room, members: room.members.filter((m) => m.board === room.board) } : room;

const ICON = { remote: Smartphone, camera: Camera, scoreboard: Tv };
/** As many entries as fit below each other. */
const ONE_COLUMN = 4;

function Device({ role, title, line, ink, saves }: Pick<Entry, "role" | "title" | "line"> & Partial<Entry>) {
  const Icon = ICON[role];
  return (
    <li className={`tv-device${saves ? " is-wide" : ""}`}>
      <span className="tv-device__icon">
        <Icon aria-hidden="true" />
      </span>
      <span className="tv-device__about">
        <span className="tv-device__title">{title}</span>
        <span className={`tv-label${ink ? " ink" : ""}`}>{line}</span>
      </span>
    </li>
  );
}

/** `homes`: what stands beside the name in a match between two homes. `away`: the other home is up, so nothing is brass. */
interface Homes {
  homes: TvState | null;
  away: boolean;
}

/** X01: the thrower on the left with the big score, everyone else in the rail. */
/** `camera`: its window stands in the rail, and what stood there makes way. `computer`: what it does, when it is up. */
function X01Stage({
  game,
  news,
  camera,
  computer,
  homes,
  away,
}: {
  game: X01State;
  news: string | null;
  camera: boolean;
  computer: ComputersTurn | null;
} & Homes) {
  const players = game.log.config.players;
  const inRows = players.length >= 4 || (camera && players.length === 3);
  const p = game.currentPlayer;
  const current = currentTurn(game);
  const stats = playerStats(game);
  const thrown = current.darts.length;
  const state = matchState(game, news, computer, homes);
  const remaining = game.remaining[p]!;
  const order = players.map((_, i) => (p + 1 + i) % players.length).filter((i) => i !== p);
  const lastScore = (i: number) => {
    const t = [...game.turns].reverse().find((t) => t.player === i && t.closed);
    return t ? t.scored : null;
  };
  return (
    <div className="tv-stage">
      <section className={`tv-thrower${away ? " is-away" : ""}`} aria-label={`${players[p]} is throwing`}>
        <div className="tv-head">
          <h1 className="tv-name" data-testid="current-player">
            {players[p]}
          </h1>
          <MatchLegs game={game} player={p} {...(inRows && { room: ROW_LEGS })} />
          <span className={`tv-state${state.is ? ` is-${state.is}` : ""}`}>{state.text}</span>
        </div>
        <span data-testid={`score-${p}`}>
          <Score size="tv-l" value={remaining} label={`${players[p]}, ${remaining} left`} />
        </span>
        <div className="tv-foot">
          <DartSlots
            darts={slotsFor(current, "x01")}
            total={visitTotal(current)}
            current={game.turnClosed || away ? undefined : thrown}
            label="This visit"
          />
          <div className="tv-foot__checkout">
            {current.bust ? (
              <span className="tv-bust">Bust</span>
            ) : game.checkout ? (
              <>
                <span className="tv-label">Checkout</span>
                <span className="tv-checkout" data-testid="checkout">
                  {game.checkout.join(" ")}
                </span>
              </>
            ) : !game.turnClosed ? (
              <>
                <span className="tv-label">Checkout</span>
                <span className="tv-checkout is-none" data-testid="checkout-none">
                  {remaining > 170 ? "Over 170" : "No checkout"}
                </span>
              </>
            ) : null}
          </div>
        </div>
      </section>
      <aside className="tv-rail" aria-label="Other players">
        {order.length > 0 && !inRows
          ? order.map((i, k) => (
              <div key={i} className="tv-other">
                <span className="spread">
                  <span className="tv-other__name">{players[i]}</span>
                  <MatchLegs game={game} player={i} />
                </span>
                <span data-testid={`score-${i}`}>
                  <Score size="tv-m" value={game.remaining[i]!} label={`${players[i]}, ${game.remaining[i]} left`} />
                </span>
                <span className="tv-meta">
                  {k === 0 && <span>Next</span>}
                  <span>
                    Avg <b>{oneDecimal(stats[i]!.threeDartAverage)}</b>
                  </span>
                  {lastScore(i) !== null && (
                    <span>
                      Last <b>{lastScore(i)}</b>
                    </span>
                  )}
                </span>
              </div>
            ))
          : order.map((i) => {
              const route = suggestCheckout(
                game.remaining[i]!,
                3,
                game.log.config.kind === "x01" ? game.log.config.outMode : "double",
              );
              return (
                <div key={i} className="tv-compact">
                  <span>
                    <span className="tv-compact__name">{players[i]}</span>
                    <span className="tv-meta">
                      <MatchLegs game={game} player={i} room={ROW_LEGS} />
                      {route ? (
                        <span className="brass">{route.join(" ")}</span>
                      ) : (
                        <span>Avg {oneDecimal(stats[i]!.threeDartAverage)}</span>
                      )}
                    </span>
                  </span>
                  <span data-testid={`score-${i}`}>
                    <Score size="tv-s" value={game.remaining[i]!} label={`${players[i]}, ${game.remaining[i]} left`} />
                  </span>
                </div>
              );
            })}
        {/* With three players the two rail blocks fill the height, so the stats would be cut off. */}
        {(players.length === 1 || (players.length === 2 && !camera)) && (
          <div className="tv-leg-stats" aria-label="This game">
            {stats.map((s) => (
              <div key={s.player} className="stack" style={{ gap: "calc(var(--k-u) * 8)" }}>
                <span>
                  <span className="k-stat__label">{s.name} avg</span>
                  <span className="k-stat__value">{oneDecimal(s.threeDartAverage)}</span>
                </span>
                <span>
                  <span className="k-stat__label">Darts</span>
                  <span className="k-stat__value">{s.darts}</span>
                </span>
              </div>
            ))}
          </div>
        )}
      </aside>
    </div>
  );
}

const MARK = ["", "/", "X", "Ⓧ"];
const SHOWN = [...CRICKET_TARGETS].reverse(); // 20 … 15, then Bull last
const ORDER = [...SHOWN.filter((t) => t !== 25), 25];

/** Cricket: the two sides around the numbers; with other player counts, one column per player. `computer`: see X01Stage. */
export function CricketStage({
  game,
  news,
  computer,
  homes = null,
  away = false,
}: {
  game: CricketState;
  news: string | null;
  computer: ComputersTurn | null;
} & Partial<Homes>) {
  const players = game.log.config.players;
  const p = game.currentPlayer;
  const current = currentTurn(game);
  const idx = (t: number) => CRICKET_TARGETS.indexOf(t as (typeof CRICKET_TARGETS)[number]);
  const closedByAll = (t: number) => game.marks.every((m) => m[idx(t)]! >= 3);
  const thrown = current.darts.length;
  const state = matchState(game, news, computer, homes);
  const side = (i: number, right: boolean) => (
    <div
      className={`tv-cricket__side${right ? " is-right" : ""}${i === p ? (away ? " is-now is-away" : " is-now") : ""}`}
    >
      <span className="row" style={right ? { flexDirection: "row-reverse" } : undefined}>
        <span className="tv-other__name" data-testid={i === p ? "current-player" : undefined}>
          {players[i]}
        </span>
        <MatchLegs game={game} player={i} />
      </span>
      <div className="tv-cricket__head" style={right ? { flexDirection: "row-reverse" } : undefined}>
        <span data-testid={`score-${i}`}>
          <Score size="tv-m" value={game.points[i]!} label={`${players[i]}, ${game.points[i]} points`} />
        </span>
        {i === p && (
          <DartSlots
            darts={slotsFor(current, "cricket")}
            current={game.turnClosed || away ? undefined : thrown}
            label="This visit"
          />
        )}
      </div>
      <span className="tv-label tv-cricket__state">
        Points
        {i === p && (
          <>
            {" · "}
            <span
              className={
                state.text === news || (homes && state.is !== "away" && state.is !== "ink") ? "brass" : undefined
              }
            >
              {state.text}
            </span>
          </>
        )}
      </span>
    </div>
  );
  if (players.length === 2) {
    return (
      <div className="tv-cricket" aria-label="Cricket">
        {side(0, false)}
        <span className="tv-label" style={{ alignSelf: "end", textAlign: "center" }}>
          Closes on 3
        </span>
        {side(1, true)}
        <div className="tv-cricket__marks">
          {ORDER.map((t) => (
            <Fragment key={t}>
              <span className="tv-cricket__cell is-left" data-testid={`marks-0-${t}`}>
                {MARK[game.marks[0]![idx(t)]!]}
              </span>
              <span className={`tv-cricket__cell tv-cricket__num${closedByAll(t) ? " is-closed" : ""}`}>
                {t === 25 ? "Bull" : t}
              </span>
              <span className="tv-cricket__cell" data-testid={`marks-1-${t}`}>
                {MARK[game.marks[1]![idx(t)]!]}
              </span>
            </Fragment>
          ))}
        </div>
      </div>
    );
  }
  // Of a column (see .tv-cricket-all .tv-table), what is left beside about six letters of the name.
  const legsRoom = Math.min(480, 1616 / players.length) - 136;
  return (
    <div className="tv-cricket-all">
      <div className="tv-head">
        <h1 className="tv-name" data-testid="current-player">
          {players[p]}
        </h1>
        <span className={`tv-state${state.is ? ` is-${state.is}` : ""}`}>{state.text}</span>
        <DartSlots
          darts={slotsFor(current, "cricket")}
          current={game.turnClosed || away ? undefined : thrown}
          label="This visit"
        />
      </div>
      <table className="tv-table" aria-label="Cricket marks" style={{ "--players": players.length } as CSSProperties}>
        <thead>
          <tr>
            <th />
            {players.map((name, i) => (
              <th key={i} className={i === p ? "is-now" : undefined}>
                <span className="tv-cricket-all__head">
                  <span className="tv-cricket-all__name">{name}</span>
                  <MatchLegs game={game} player={i} room={legsRoom} />
                </span>
                <span data-testid={`score-${i}`}>
                  <Score size="tv-s" value={game.points[i]!} label={`${game.points[i]} points`} />
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ORDER.map((t) => (
            <tr key={t}>
              <td className={closedByAll(t) ? "dim" : undefined}>{t === 25 ? "Bull" : t}</td>
              {players.map((_, i) => (
                <td key={i} data-testid={`marks-${i}-${t}`}>
                  {MARK[game.marks[i]![idx(t)]!]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Practice games. Around the Clock: the target big, progress under it. Bob's 27: the score big, the
 * target in the Aim box. Checkout practice and 121: the finish big (what the visit has left), the route in the
 * Checkout box, and how the others did in the rail. Weakest doubles: the double big, and why it is this one.
 * High score: the score big, and this turn in a box. Halve it and Shanghai: the target big, and the score in a box.
 */
function PracticeStage({ game, news }: { game: PracticeState; news: string | null }) {
  const players = game.log.config.players;
  const p = game.currentPlayer;
  const current = currentTurn(game);
  const thrown = current.darts.length;
  const checkedOut = game.kind === "checkout" && game.turnClosed && current.darts.at(-1)?.marks === 1;
  const isHalved = game.kind === "scoring" && game.turnClosed && game.rounds[p]!.at(-1)!.halved;
  const special = checkedOut ? "Checked out" : isHalved ? "Halved" : null;
  const state = special && !news ? `${special} · take the darts out` : turnState(game, thrown, news);
  const second = secondLine(game, p);
  const box = game.kind === "scoring" ? scoreBox(game, p) : null;
  const aim = aimFor(game, p);
  const order = players.map((_, i) => (p + 1 + i) % players.length).filter((i) => i !== p);
  return (
    <div className="tv-stage">
      <section className="tv-thrower" aria-label={`${players[p]} is throwing`}>
        <div className="tv-head">
          <h1 className="tv-name" data-testid="current-player">
            {players[p]}
          </h1>
          <MatchLegs game={game} player={p} {...(order.length > 0 && { room: ROW_LEGS })} />
          <span className="tv-state">{state}</span>
        </div>
        <span data-testid={`score-${p}`}>
          <Score size="tv-l" value={practiceValue(game, p)} label={practiceLabel(game, p)} />
        </span>
        <span className="tv-label">{practiceNote(game, p)}</span>
        {second && (
          <span className={`tv-label${second.isInk ? " tv-label--ink" : ""}`} data-testid="why">
            {second.text}
          </span>
        )}
        <div className="tv-foot">
          <DartSlots
            darts={slotsFor(current, game.kind)}
            current={game.turnClosed ? undefined : thrown}
            label="This visit"
          />
          {box && box.value !== null && (
            <div>
              <span className="tv-label">{box.label}</span>
              <span className="tv-checkout tv-checkout--ink" data-testid="score-box">
                {box.value}
              </span>
            </div>
          )}
          {/* Where it is the big value already there is no box. */}
          {(game.kind === "checkout" || game.kind === "bobs27") && aim && !game.turnClosed && (
            <div>
              <span className="tv-label">{game.kind === "checkout" ? "Checkout" : "Aim"}</span>
              <span className="tv-checkout" data-testid="aim">
                {aim}
              </span>
            </div>
          )}
        </div>
      </section>
      {order.length > 0 && (
        <aside className="tv-rail" aria-label="Other players">
          {order.map((i) => {
            const { value, note } = practiceRow(game, i);
            return (
              <div key={i} className="tv-compact">
                <span>
                  <span className="tv-compact__name">{players[i]}</span>
                  <span className="tv-meta">
                    <MatchLegs game={game} player={i} room={ROW_LEGS} />
                    <span>{note}</span>
                  </span>
                </span>
                <span data-testid={`score-${i}`}>
                  <Score
                    size="tv-s"
                    value={value}
                    label={practiceLabel(game, i)}
                    className={game.kind === "bobs27" && game.out[i] ? "is-out" : undefined}
                  />
                </span>
              </div>
            );
          })}
        </aside>
      )}
    </div>
  );
}
/** What the circles may take in a compact row, beside a checkout of three darts. The thrower follows it there. */
const ROW_LEGS = 100;

/**
 * Legs won as dots, only in matches of more than one leg. `room`: how wide it may be, in units of the TV's canvas. Where the circles don't fit it is a number. By default that is
 * what the rail leaves beside the longest word of a name, such as Bartholomeus, and the thrower follows it.
 */
function MatchLegs({ game, player, room = 172 }: { game: GameState; player: number; room?: number }) {
  const [won, of] = [game.legsWon[player]!, game.legsToWin];
  if (of <= 1) return null;
  if (of * 36 - 12 > room)
    return (
      <span className="tv-label tv-legs" role="img" aria-label={`${won} of ${of} legs`}>
        {won}/{of}
      </span>
    );
  return (
    <span className="tv-legs">
      <Legs won={won} of={of} />
    </span>
  );
}
