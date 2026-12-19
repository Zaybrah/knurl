import type { Member } from "@knurl/protocol";
import { Banner } from "@knurl/ui";
import type { ReactNode } from "react";
import type { RoomConnection } from "../useRoom";

const CONNECTION = {
  connecting: { text: "Connecting", tone: "dim" },
  open: { text: "Connected", tone: "ok" },
  reconnecting: { text: "Reconnecting", tone: "bad" },
  "no-room": { text: "Room not found", tone: "bad" },
  "room-full": { text: "Room full", tone: "bad" },
} as const;

/** The context line at the top of phone screens: room, game and connection. */
export function PhoneBar({
  code,
  room,
  context,
}: {
  code: string;
  room: RoomConnection;
  context?: string | undefined;
}) {
  const c = CONNECTION[room.status];
  return (
    <>
      <header className="phone-bar spread">
        <span>
          Room {code}
          {context ? ` · ${context}` : ""}
        </span>
        <span data-testid="connection" data-status={room.status}>
          <span className={`dot${c.tone === "dim" ? "" : ` dot--${c.tone}`}`} aria-hidden="true" />
          {c.text}
        </span>
      </header>
      {room.status === "reconnecting" && (
        <Banner tone="bad">Connection lost. The scores are safe on the server. Reconnecting…</Banner>
      )}
      {room.error && <Banner tone="bad">{room.error}</Banner>}
    </>
  );
}

/** Which roles are connected, as dots with words (never colour alone). */
export function DeviceDots({ members }: { members: Member[] }) {
  const has = (role: Member["role"]) => members.some((m) => m.role === role);
  return (
    <>
      {(["camera", "remote"] as const).map((role) => (
        <span key={role}>
          <span className={`dot${has(role) ? " dot--ok" : ""}`} aria-hidden="true" />
          {role === "camera" ? "Camera" : "Remote"}
          <span className="k-sr">{has(role) ? " connected" : " not connected"}</span>
        </span>
      ))}
    </>
  );
}

/** The TV's top bar. Connection problems replace it with a banner of the same height. */
export function TvBar({ room, children }: { room: RoomConnection; children: ReactNode }) {
  if (room.status === "reconnecting" || room.status === "connecting") {
    return (
      <header className="tv-bar">
        <Banner tone={room.status === "reconnecting" ? "bad" : "info"}>
          {room.status === "reconnecting"
            ? "Connection lost. The scores are safe on the server. Reconnecting…"
            : "Connecting to the room…"}
        </Banner>
      </header>
    );
  }
  return (
    <header className="tv-bar">
      <strong>Knurl</strong>
      <span className="row" style={{ gap: "calc(var(--k-u) * 40)" }}>
        {children}
      </span>
      {room.error && (
        <span className="k-sr" role="alert">
          {room.error}
        </span>
      )}
    </header>
  );
}
