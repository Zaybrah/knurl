import { Button } from "@knurl/ui";
import { useLocation } from "wouter";
import type { ConnectionStatus } from "../useRoom";

/** Final screens for a room that cannot be joined. */
export function RoomUnavailable({
  code,
  status,
}: {
  code: string;
  status: Extract<ConnectionStatus, "no-room" | "room-full">;
}) {
  const [, navigate] = useLocation();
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
