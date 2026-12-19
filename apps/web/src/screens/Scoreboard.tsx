import { DartSlots } from "../components/DartSlots";
import { GameSetup } from "../components/GameSetup";
import { GameStats } from "../components/GameStats";
import { JoinQr } from "../components/JoinQr";
import { ScoreTable } from "../components/ScoreTable";
import { RoomUnavailable } from "../components/RoomUnavailable";
import { StatusBar } from "../components/StatusBar";
import { useRoom } from "../useRoom";

export function Scoreboard({ code }: { code: string }) {
  const room = useRoom(code, "scoreboard");
  const { game, send } = room;
  if (room.status === "no-room" || room.status === "room-full")
    return <RoomUnavailable code={code} status={room.status} />;
  const current = game?.turns[game.turnIndex];
  const players = game?.log.config.players ?? [];
  return (
    <main className="scoreboard">
      <StatusBar code={code} room={room} />
      {!game ? (
        <div className="split">
          <JoinQr code={code} />
          <GameSetup onStart={send} />
        </div>
      ) : (
        <>
          <ScoreTable game={game} />
          {game.finished ? (
            <section aria-label="Result">
              <h2 data-testid="winner">{players[game.winner!]} wins!</h2>
              <GameStats game={game} />
              <div className="split">
                <GameSetup key={room.snapshot?.id} previous={game.log.config} onStart={send} />
                <JoinQr code={code} size={140} />
              </div>
            </section>
          ) : (
            <section aria-label="Current turn" className="turn">
              <div>
                <h2 data-testid="current-player">
                  {players[game.currentPlayer]} to throw · round {game.round}
                </h2>
                {current && <DartSlots turn={game.turnIndex} darts={current.darts} label="This turn" />}
                {game.kind === "x01" && game.checkout && (
                  <p data-testid="checkout">Checkout: {game.checkout.join(" ")}</p>
                )}
                {current?.bust && <p className="bust">Bust!</p>}
                {game.turnClosed && !current?.bust && <p>Take the darts out</p>}
              </div>
              <JoinQr code={code} size={96} />
            </section>
          )}
        </>
      )}
    </main>
  );
}
