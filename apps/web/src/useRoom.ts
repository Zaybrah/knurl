import {
  fromSnapshot,
  parseServerMessage,
  PROTOCOL_VERSION,
  type GameCommandInput,
  type GameSnapshot,
  type Member,
  type Role,
  type ServerMessage,
} from "@knurl/protocol";
import { gameState, type GameState } from "@knurl/rules";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type ConnectionStatus = "connecting" | "open" | "reconnecting" | "no-room";

export interface RoomConnection {
  status: ConnectionStatus;
  members: Member[];
  snapshot: GameSnapshot | null;
  game: GameState | null;
  cause: Extract<ServerMessage, { type: "state" }>["cause"] | null;
  /** The last error the server sent, cleared after a few seconds. */
  error: string | null;
  send: (command: GameCommandInput) => void;
}

const WS_NO_ROOM = 4404;

function wsUrl(): string {
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
}

/** Joins a room with a role and keeps the connection alive. */
export function useRoom(code: string, role: Role): RoomConnection {
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [members, setMembers] = useState<Member[]>([]);
  const [snapshot, setSnapshot] = useState<GameSnapshot | null>(null);
  const [cause, setCause] = useState<RoomConnection["cause"]>(null);
  const [error, setError] = useState<string | null>(null);
  const ws = useRef<WebSocket | null>(null);

  useEffect(() => {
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
          setStatus("open");
        } else if (m.type === "members") {
          setMembers(m.members);
        } else if (m.type === "state") {
          setSnapshot(m.game);
          setCause(m.cause ?? null);
        } else {
          setError(m.message);
        }
      };
      socket.onclose = (e) => {
        if (stopped) return;
        if (e.code === WS_NO_ROOM) return setStatus("no-room");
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
  }, [code, role]);

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 4000);
    return () => clearTimeout(t);
  }, [error]);

  const send = useCallback((command: GameCommandInput) => {
    const socket = ws.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(command));
    else setError("Not connected; trying again…");
  }, []);

  const game = useMemo(() => (snapshot ? gameState(fromSnapshot(snapshot)) : null), [snapshot]);
  return { status, members, snapshot, game, cause, error, send };
}
