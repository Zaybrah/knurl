import {
  CLOSE_CODES,
  fromSnapshot,
  parseServerMessage,
  PROTOCOL_VERSION,
  RoomCodeSchema,
  type GameCommandInput,
  type GameSnapshot,
  type Member,
  type Role,
} from "@knurl/protocol";
import { windowState, type GameState } from "@knurl/rules";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** "no-room", "room-full" and "outdated" (this page is older than the server) are final: the hook stops reconnecting. */
export type ConnectionStatus = "connecting" | "open" | "reconnecting" | "no-room" | "room-full" | "outdated";

export interface RoomConnection {
  status: ConnectionStatus;
  /** This device's id in the room, once joined. */
  clientId: string | null;
  members: Member[];
  snapshot: GameSnapshot | null;
  game: GameState | null;
  /** The last error the server sent, cleared after a few seconds. */
  error: string | null;
  /**
   * The request id of the last command the server refused, with a fresh object per refusal. The id is "*"
   * when the connection's rate limit dropped messages before they were read, so any of them may be lost.
   */
  refused: { id: string } | null;
  send: (command: GameCommandInput) => void;
}

function wsUrl(): string {
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
}

/** Joins a room with a role and keeps the connection alive. */
export function useRoom(code: string, role: Role): RoomConnection {
  const valid = RoomCodeSchema.safeParse(code).success;
  const [status, setStatus] = useState<ConnectionStatus>(valid ? "connecting" : "no-room");
  const [members, setMembers] = useState<Member[]>([]);
  const [clientId, setClientId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<GameSnapshot | null>(null);
  // `at` makes a repeated message a new state, so its timer restarts.
  const [error, setError] = useState<{ message: string; at: number } | null>(null);
  const [refused, setRefused] = useState<{ id: string } | null>(null);
  const ws = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (!valid) return;
    let stopped = false;
    let retries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      const socket = new WebSocket(wsUrl());
      ws.current = socket;
      socket.onopen = () => {
        socket.send(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, room: code, role }));
      };
      socket.onmessage = (e: MessageEvent<string>) => {
        const parsed = parseServerMessage(e.data);
        if (!parsed.ok) return;
        const m = parsed.value;
        if (m.type === "welcome") {
          retries = 0;
          setClientId(m.clientId);
          setStatus("open");
        } else if (m.type === "members") {
          setMembers(m.members);
        } else if (m.type === "state") {
          setSnapshot(m.game);
        } else {
          setError({ message: m.message, at: Date.now() });
          if (m.id !== undefined) setRefused({ id: m.id });
          else if (m.code === "rate-limited") setRefused({ id: "*" });
        }
      };
      socket.onclose = (e) => {
        if (stopped) return;
        if (e.code === CLOSE_CODES.noRoom) return setStatus("no-room");
        if (e.code === CLOSE_CODES.roomFull) return setStatus("room-full");
        if (e.code === CLOSE_CODES.outdated) return setStatus("outdated");
        setStatus("reconnecting");
        timer = setTimeout(connect, Math.min(10_000, 500 * 2 ** retries++));
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      ws.current?.close();
    };
  }, [code, role, valid]);

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 4000);
    return () => clearTimeout(t);
  }, [error]);

  const send = useCallback((command: GameCommandInput) => {
    const socket = ws.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(command));
    // Never drop a command silently: say it was not sent (the screens also disable input until connected).
    else setError({ message: "Not sent: not connected to the room yet. Try again in a moment.", at: Date.now() });
  }, []);

  const game = useMemo(() => (snapshot ? windowState(fromSnapshot(snapshot)) : null), [snapshot]);
  return { status, clientId, members, snapshot, game, error: error?.message ?? null, refused, send };
}
