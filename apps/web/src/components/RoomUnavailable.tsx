import type { Role } from "@knurl/protocol";
import { Button } from "@knurl/ui";
import { useEffect } from "react";
import { useLocation } from "wouter";
import { arrives, MOVES_MS, type Move } from "../moving";
import { knownBoard } from "../matchKey";
import { reloadToLatest } from "../reload";
import { MatchOver } from "../screens/JoinMatch";
import type { ConnectionStatus } from "../useRoom";

type Final = Exclude<ConnectionStatus, "connecting" | "open" | "reconnecting">;
export const isFinal = (status: ConnectionStatus): status is Final =>
  status !== "connecting" && status !== "open" && status !== "reconnecting";

/** On its way to another room, as the same kind of device. */
function Moving({ move, role }: { move: Move; role: string }) {
  const [, navigate] = useLocation();
  useEffect(() => {
    const timer = setTimeout(() => {
      arrives(move, Date.now());
      navigate(`/r/${move.room}/${role}`, { replace: true });
    }, MOVES_MS);
    return () => clearTimeout(timer);
  }, [move, role, navigate]);
  return (
    <main className="moving">
      <p role="status">{move.text}</p>
    </main>
  );
}

/** In the first home, after a match that this device came into with its code. It never came from their own room. */
const cameInText = (role: Role) =>
  role === "scoreboard"
    ? "This screen came in with the code of the match, so it can't find your own room by itself. Type the code of your own room. It's on your other devices."
    : "This phone came in with the QR code of the match, so it can't find your own room by itself. Scan the QR code on your TV.";

/** Final screens for a room that cannot be joined, or isn't where this device belongs any more. */
export function RoomUnavailable({
  code,
  status,
  move,
  role,
  waiting,
}: {
  code: string;
  status: Final;
  move: Move | null;
  role: Role;
  /** Queued commands this page could not send, by count ("2 darts and Next player"). */
  waiting?: string;
}) {
  const [, navigate] = useLocation();
  if (move) return <Moving move={move} role={role} />;
  if (status === "match-over" && knownBoard(code) === 2) return <MatchOver room={code} />;
  if (status === "outdated") {
    return (
      <main className="phone" data-testid="room-unavailable" data-reason={status}>
        <h1 className="phone-title">Knurl was updated</h1>
        <p className="muted">
          This page is from before the update. Reload it to rejoin room {code}; the game carries on.
        </p>
        {waiting && (
          <p className="muted" data-testid="kept-queue">
            Not sent yet: {waiting}. They are kept, and sent after the reload.
          </p>
        )}
        <Button variant="primary" size="lg" block onClick={() => void reloadToLatest()}>
          Reload
        </Button>
      </main>
    );
  }
  return (
    <main className="phone" data-testid="room-unavailable" data-reason={status}>
      {status === "no-room" ? (
        <>
          <h1 className="phone-title">Room {code} does not exist</h1>
          <p className="muted">Check the code on the TV, or start a new room.</p>
        </>
      ) : status === "match-over" ? (
        <>
          <h1 className="phone-title">The match room is closed.</h1>
          {knownBoard(code) === 1 && <p>{cameInText(role)}</p>}
        </>
      ) : (
        <>
          <h1 className="phone-title">Room {code} is full</h1>
          <p className="muted">
            A room holds up to 16 devices. Close Knurl on a device you are not using, then try again.
          </p>
        </>
      )}
      <Button variant="primary" size="lg" block onClick={() => navigate("/join")}>
        {status === "match-over" ? "Type a code" : "Join another room"}
      </Button>
    </main>
  );
}
