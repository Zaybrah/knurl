import type { RoomConnection } from "../useRoom";

/** Connection state and the last error, as one line at the top of a screen. */
export function StatusBar({ code, room }: { code: string; room: RoomConnection }) {
  const label = {
    connecting: "Connecting…",
    open: "Connected",
    reconnecting: "Reconnecting…",
    "no-room": "Room not found",
    "room-full": "Room full",
  }[room.status];
  return (
    <header className="status">
      <span>
        Room <strong>{code}</strong>
      </span>
      <span data-testid="connection" data-status={room.status}>
        {label}
      </span>
      {room.status === "open" && (
        <span>{room.members.length === 1 ? "1 device" : `${room.members.length} devices`}</span>
      )}
      {room.error && (
        <span role="alert" className="error">
          {room.error}
        </span>
      )}
    </header>
  );
}
