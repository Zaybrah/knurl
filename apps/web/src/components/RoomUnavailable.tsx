import type { ConnectionStatus } from "../useRoom";

/** Final screens for a room that cannot be joined. */
export function RoomUnavailable({
  code,
  status,
}: {
  code: string;
  status: Extract<ConnectionStatus, "no-room" | "room-full">;
}) {
  return (
    <main data-testid="room-unavailable" data-reason={status}>
      {status === "no-room" ? (
        <h1>Room {code} does not exist</h1>
      ) : (
        <>
          <h1>Room {code} is full</h1>
          <p>A room holds up to 16 devices. Close Knurl on a device you are not using, then try again.</p>
        </>
      )}
      <a href="/">Go to the start page</a>
    </main>
  );
}
