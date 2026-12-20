import { Button } from "@knurl/ui";
import { useLocation } from "wouter";
import { reloadToLatest } from "../reload";
import type { ConnectionStatus } from "../useRoom";

/** Final screens for a room that cannot be joined. */
export function RoomUnavailable({
  code,
  status,
  waiting,
}: {
  code: string;
  status: Extract<ConnectionStatus, "no-room" | "room-full" | "outdated">;
  /** Queued commands this page could not send, by count ("2 darts and Next player"). */
  waiting?: string;
}) {
  const [, navigate] = useLocation();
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
      ) : (
        <>
          <h1 className="phone-title">Room {code} is full</h1>
          <p className="muted">
            A room holds up to 16 devices. Close Knurl on a device you are not using, then try again.
          </p>
        </>
      )}
      <Button variant="primary" size="lg" block onClick={() => navigate("/join")}>
        Join another room
      </Button>
    </main>
  );
}
