import type { Member } from "@knurl/protocol";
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
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { useCaller } from "../caller/useCaller";
import { DeviceDots, PicturesLine, isIdle, picturesText, savesPictures, TvBar } from "../components/Bars";
import { CallerToggle } from "../components/CallerToggle";
import { GameSetup } from "../components/GameSetup";
import { JoinQr } from "../components/JoinQr";
import { LegWon } from "../components/LegWon";
import { MatchSummary } from "../components/MatchSummary";
import { RoomUnavailable } from "../components/RoomUnavailable";
import { currentTurn, gameLabel, oneDecimal, slotsFor, visitTotal } from "../format";
import { aimFor, practiceLabel, practiceNote, practiceValue, type PracticeState } from "../practice";
import { gamesPath } from "../routes";
import { useRoom, type RoomConnection } from "../useRoom";
import { useWakeLock } from "../useWakeLock";

export function Scoreboard({ code }: { code: string }) {
  const room = useRoom(code, "scoreboard");
  // The setup form remembers which game it was opened over ("none" before any game). When another
  // game arrives, started from a phone, the form closes so this screen never abandons it unasked.
  const [setupFor, setSetupFor] = useState<string | null>(null);
  useWakeLock(true);
  const { game, snapshot, send } = room;
  const caller = useCaller(snapshot?.id ?? null, game, room.status === "open");
  const gameId = snapshot?.id ?? "none";
  const setupOpen = setupFor !== null && setupFor === gameId;
  if (setupFor !== null && setupFor !== gameId) setSetupFor(null);
  if (room.status === "no-room" || room.status === "room-full" || room.status === "outdated")
    return <RoomUnavailable code={code} status={room.status} />;
  const start: typeof send = (c) => {
    if (game && !game.finished && !confirm("Start a new game? The game in progress will be abandoned.")) return;
    setSetupFor(null);
    send(c);
  };

  if (!game || setupOpen) {
    return (
      <Lobby
        code={code}
        room={room}
        setup={setupOpen}
        onSetup={() => setSetupFor(gameId)}
        onCancel={() => setSetupFor(null)}
        onStart={start}
        previous={game?.log.config}
      />
    );
  }
  return (
    <div className="tv">
      <TvBar room={room}>
        <span data-testid="game-label">
          {gameLabel(game.log.config)}
          {!game.finished && (
            <>
              {game.legsToWin > 1 && <span data-testid="leg">{` · Leg ${game.leg + 1}`}</span>}
              {/* Checkout practice counts finishes on the stage; a round number would only crowd the bar. */}
              {game.kind !== "checkout" && !picturesText(room.members, room.testEvening) && (
                <>
                  {" · "}
                  <span data-testid="round">Round {game.round}</span>
                </>
              )}
            </>
          )}
        </span>
        <span>
          Room <strong>{code}</strong>
        </span>
        <DeviceDots room={room} />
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
          </div>
        </div>
      ) : game.legWinner !== null ? (
        <LegWon game={game} onNext={() => send({ type: "takeout" })} />
      ) : game.kind === "x01" ? (
        <X01Stage game={game} />
      ) : game.kind === "cricket" ? (
        <CricketStage game={game} />
      ) : (
        <PracticeStage game={game} />
      )}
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
}: {
  code: string;
  room: RoomConnection;
  setup: boolean;
  onSetup: () => void;
  onCancel: () => void;
  onStart: RoomConnection["send"];
  previous: GameState["log"]["config"] | undefined;
}) {
  const others = room.members.filter((m) => m.clientId !== room.clientId);
  const icon = { remote: Smartphone, camera: Camera, scoreboard: Tv } as const;
  if (setup) {
    // In place of the lobby, at TV size, so Start game is on screen without scrolling.
    return (
      <div className="tv">
        <TvBar room={room}>
          <span>Room {code}</span>
          <PicturesLine room={room} />
        </TvBar>
        <div className="tv-setup">
          <GameSetup
            onCancel={onCancel}
            key={previous ? "again" : "new"}
            previous={previous}
            onStart={onStart}
            disabled={room.status !== "open"}
            code={code}
            aside={
              <div className="setup-join">
                <JoinQr code={code} />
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
      <TvBar room={room}>
        <span>Room {code}</span>
        <PicturesLine room={room} />
      </TvBar>
      <div className="tv-lobby">
        <div>
          <h1>Scan to join</h1>
          <JoinQr code={code} />
        </div>
        <div className="stack" style={{ gap: "calc(var(--k-u) * 24)" }}>
          <div>
            <span className="tv-label">Room code</span>
            <div className="tv-code" data-testid="room-code">
              {code}
            </div>
            <p className="tv-text">
              Or open <b>{location.host}</b> and type the code.
            </p>
          </div>
          <div className="tv-devices" aria-label="In this room">
            <span className="tv-label">
              In this room
              {room.testEvening && <b className="tv-devices__test"> · Test evening: enter every dart on a remote</b>}
            </span>
            <Device Icon={Tv} title="This screen" meta="Scoreboard" />
            {others.map((m) => (
              <Device
                key={m.clientId}
                Icon={icon[m.role]}
                title={m.name ?? m.role[0]!.toUpperCase() + m.role.slice(1)}
                meta={m.role === "camera" ? <CameraLine member={m} testEvening={room.testEvening} /> : m.role}
              />
            ))}
            {others.length === 0 && (
              <p className="tv-text">No phones yet. Scan the code with a phone and choose Remote to keep score.</p>
            )}
          </div>
          <div className="row">
            <p className="tv-text">Start a game from a remote,</p>
            <Button variant="ghost" className="tv-btn" onClick={onSetup}>
              or set one up here
            </Button>
            <Link href={gamesPath(code)} className="tv-text link-more">
              Past games
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Someone who walks past the board doesn't change what the TV says. */
const LOST_MS = 5000;
const CAMERA_LINE = {
  watching: { text: "Counts darts once a game starts" },
  "no-board": { text: "Can't see the board", ink: true },
  starting: { text: "Getting ready" },
  error: { text: "Not working. Check the phone.", ink: true },
};

/** What a camera can do now. Here people look when they come in, so one that saves pictures says what that means. */
function CameraLine({ member: m, testEvening }: { member: Member; testEvening: boolean }) {
  const status = m.camera?.status;
  const [shown, setShown] = useState(status);
  if (status !== "no-board" && shown !== status) setShown(status);
  const lost = status === "no-board" && shown !== "no-board";
  useEffect(() => {
    if (!lost) return;
    const timer = setTimeout(() => setShown("no-board"), LOST_MS);
    return () => clearTimeout(timer);
  }, [lost]);
  if (savesPictures(m)) return <span className="ink">Saves pictures of the board. You can get in them.</span>;
  if (isIdle(m)) return "Doesn't count darts by itself";
  if (!shown) return "Camera";
  if (testEvening && shown === "watching") return "Only watches";
  const line: { text: string; ink?: boolean } = CAMERA_LINE[shown];
  return line.ink ? <span className="ink">{line.text}</span> : line.text;
}

function Device({ Icon, title, meta }: { Icon: typeof Tv; title: string; meta: ReactNode }) {
  return (
    <div className="tv-device">
      <span className="tv-device__icon">
        <Icon aria-hidden="true" />
      </span>
      <span>
        <span className="tv-device__title">{title}</span>
        <span className="tv-label tv-device__role">{meta}</span>
      </span>
      <span className="tv-device__state">Connected</span>
    </div>
  );
}

/** X01: the thrower on the left with the big score, everyone else in the rail. */
function X01Stage({ game }: { game: X01State }) {
  const players = game.log.config.players;
  const p = game.currentPlayer;
  const current = currentTurn(game);
  const stats = playerStats(game);
  const thrown = current.darts.length;
  const state = current.bust ? "Bust" : game.turnClosed ? "Take the darts out" : `Dart ${thrown + 1} of 3`;
  const remaining = game.remaining[p]!;
  const order = players.map((_, i) => (p + 1 + i) % players.length).filter((i) => i !== p);
  const lastScore = (i: number) => {
    const t = [...game.turns].reverse().find((t) => t.player === i && t.closed);
    return t ? t.scored : null;
  };
  return (
    <div className="tv-stage">
      <section className="tv-thrower" aria-label={`${players[p]} is throwing`}>
        <div className="tv-head">
          <h1 className="tv-name" data-testid="current-player">
            {players[p]}
          </h1>
          <MatchLegs game={game} player={p} />
          <span className={`tv-state${current.bust ? " is-bad" : ""}`}>{state}</span>
        </div>
        <span data-testid={`score-${p}`}>
          <Score size="tv-l" value={remaining} label={`${players[p]}, ${remaining} left`} />
        </span>
        <div className="tv-foot">
          <DartSlots
            darts={slotsFor(current, "x01")}
            total={visitTotal(current)}
            current={game.turnClosed ? undefined : thrown}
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
        {order.length > 0 && order.length <= 2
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
        {players.length <= 2 && (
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

/** Cricket: the two sides around the numbers; with other player counts, one column per player. */
function CricketStage({ game }: { game: CricketState }) {
  const players = game.log.config.players;
  const p = game.currentPlayer;
  const current = currentTurn(game);
  const idx = (t: number) => CRICKET_TARGETS.indexOf(t as (typeof CRICKET_TARGETS)[number]);
  const closedByAll = (t: number) => game.marks.every((m) => m[idx(t)]! >= 3);
  const thrown = current.darts.length;
  const side = (i: number, right: boolean) => (
    <div className={`tv-cricket__side${right ? " is-right" : ""}${i === p ? " is-now" : ""}`}>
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
            current={game.turnClosed ? undefined : thrown}
            label="This visit"
          />
        )}
      </div>
      <span className="tv-label">
        {i === p ? `Points · ${game.turnClosed ? "Take the darts out" : `Dart ${thrown + 1} of 3`}` : "Points"}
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
  return (
    <div className="stack" style={{ paddingTop: "calc(var(--k-u) * 40)", gap: "calc(var(--k-u) * 32)" }}>
      <div className="tv-head">
        <h1 className="tv-name" data-testid="current-player">
          {players[p]}
        </h1>
        <span className="tv-state">{game.turnClosed ? "Take the darts out" : `Dart ${thrown + 1} of 3`}</span>
        <DartSlots
          darts={slotsFor(current, "cricket")}
          current={game.turnClosed ? undefined : thrown}
          label="This visit"
        />
      </div>
      <table className="tv-table" aria-label="Cricket marks">
        <thead>
          <tr>
            <th />
            {players.map((name, i) => (
              <th key={i} className={i === p ? "brass" : undefined}>
                {name} · <span data-testid={`score-${i}`}>{game.points[i]}</span>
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
 * target in the Aim box. Checkout practice: the finish big (what the visit has left), the route in the
 * Checkout box, and the others' checkouts in the rail.
 */
function PracticeStage({ game }: { game: PracticeState }) {
  const players = game.log.config.players;
  const p = game.currentPlayer;
  const current = currentTurn(game);
  const thrown = current.darts.length;
  const checkedOut = game.kind === "checkout" && game.turnClosed && current.darts.at(-1)?.marks === 1;
  const state = checkedOut
    ? "Checked out · take the darts out"
    : game.turnClosed
      ? "Take the darts out"
      : `Dart ${thrown + 1} of 3`;
  const aim = aimFor(game, p);
  const order = players.map((_, i) => (p + 1 + i) % players.length).filter((i) => i !== p);
  return (
    <div className="tv-stage">
      <section className="tv-thrower" aria-label={`${players[p]} is throwing`}>
        <div className="tv-head">
          <h1 className="tv-name" data-testid="current-player">
            {players[p]}
          </h1>
          <MatchLegs game={game} player={p} />
          <span className="tv-state">{state}</span>
        </div>
        <span data-testid={`score-${p}`}>
          <Score size="tv-l" value={practiceValue(game, p)} label={practiceLabel(game, p)} />
        </span>
        <span className="tv-label">{practiceNote(game, p)}</span>
        <div className="tv-foot">
          <DartSlots
            darts={slotsFor(current, game.kind)}
            current={game.turnClosed ? undefined : thrown}
            label="This visit"
          />
          {game.kind !== "clock" && aim && !game.turnClosed && (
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
            const next = aimFor(game, i);
            return (
              <div key={i} className="tv-compact">
                <span>
                  <span className="tv-compact__name">{players[i]}</span>
                  <span className="tv-meta">
                    <span>{game.kind === "bobs27" && next ? `Next: ${next}` : practiceNote(game, i)}</span>
                  </span>
                </span>
                <span data-testid={`score-${i}`}>
                  <Score
                    size="tv-s"
                    value={practiceValue(game, i)}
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
/** Legs won as dots, only in matches of more than one leg. */
function MatchLegs({ game, player }: { game: GameState; player: number }) {
  if (game.legsToWin <= 1) return null;
  return (
    <span style={{ fontSize: "calc(var(--k-u) * 24)" }}>
      <Legs won={game.legsWon[player]!} of={game.legsToWin} />
    </span>
  );
}
