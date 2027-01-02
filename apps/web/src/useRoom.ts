import {
  CLOSE_CODES,
  fromSnapshot,
  parseServerMessage,
  PROTOCOL_VERSION,
  RoomCodeSchema,
  type Bull,
  type ClientMessageInput,
  type GameSnapshot,
  type Member,
  type Role,
  type ServerMessage,
} from "@knurl/protocol";
import { GAME_NAMES, windowState, type GameState, type Segment } from "@knurl/rules";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isAway } from "./elsewhere";
import { forgetKeptQueue, keepQueue, keptQueue } from "./keptQueue";
import { keptText, outText, tookOutText } from "./boardTexts";
import {
  dropMatchKey,
  forgetMatch,
  homeOf,
  keepBoard,
  keepMatchKey,
  knownBoard,
  matchKey,
  matchKeyWorks,
} from "./matchKey";
import { ARRIVED_MS, arrivedIn, moveFor, staysBehind, wayBack, type Move } from "./moving";
import { notAddedAfter, type NotAdded } from "./notAdded";
import { expectFrom, withPending, type Expect, type QueueInput, type QueuedCommand } from "./pending";

/**
 * "no-room", "room-full", "outdated" (this page is older than the server), "match-over" and "moving" (see Move) are final:
 * the hook stops reconnecting.
 */
export type ConnectionStatus =
  "connecting" | "open" | "reconnecting" | "no-room" | "room-full" | "outdated" | "match-over" | "moving";

/** A queued command, and whether it has been sent on some connection (then the server may have it). */
export interface PendingEntry {
  command: QueuedCommand;
  sent: boolean;
  /** It was here when a connection came back, so what others did meanwhile goes before it. */
  waited?: true;
}

/** `away`: nothing counts here now, because the computer or the other home is up. */
export interface Ahead {
  game: GameState;
  expect: Expect;
  seq: number;
  testEvening: boolean;
  away: boolean;
}

/** Queued commands the server refused, with its reason. A new object for every refusal. */
export interface Dropped {
  commands: QueuedCommand[];
  message: string;
}

type StateMessage = Extract<ServerMessage, { type: "state" }>;
export type Denied = Omit<NonNullable<Member["denied"]>, "wait"> & { until: number };

export interface RoomConnection {
  status: ConnectionStatus;
  /** Where it goes while "moving". */
  move: Move | null;
  /** What to say for some seconds: that it is back in this room, or what somebody did with a device. */
  notice: string | null;
  tell: (text: string) => void;
  /** The device that the first home let in at the other board, and that nobody there has answered for. */
  guest: Extract<ServerMessage, { type: "members" }>["guest"] | null;
  /** A board said no to this device, or took it out. `until`: when it can ask again, in ms since 1970. */
  denied: Denied | null;
  /** Comes in again, with the key that it has now. */
  rejoin: () => void;
  /** The other devices of this home went back to their own room, and this one doesn't know which that is. */
  behind: boolean;
  /** This server has matches between two homes. */
  twoHomes: boolean;
  /** A match of this home waits while it plays here: see `waiting` in `members`. */
  waiting: NonNullable<Extract<ServerMessage, { type: "members" }>["waiting"]> | null;
  /** This device's id in the room, once joined. */
  clientId: string | null;
  members: Member[];
  /** People score by hand here, and what a camera sees doesn't count. */
  testEvening: boolean;
  snapshot: GameSnapshot | null;
  /** Where this device is, in a match between two homes. */
  board: number | undefined;
  /** Both boards with their names, in the room of such a match. */
  boards: readonly { board: number; name: string }[] | null;
  /** The turn that waits for a Next, because somebody took it back when it was full. Otherwise it goes over by itself. */
  waitsForNext: number | null;
  /** What waits at this board for a turn that hasn't begun, because the other home is up. */
  held: StateMessage["held"] | null;
  /** A camera at this board still sees the darts of a turn that is over. */
  dartsLeft: boolean;
  /** The turn at this board in which the cameras saw a fourth dart, so one of its three is probably wrong. */
  fourthDart: number | null;
  /** In a match between two homes: what they saw it hit. */
  fourthHit: Segment | null;
  /** The turn of which a camera asks whether its darts are out: it won't end by itself. */
  dartsOut: number | null;
  /** The computer's turn, when it hasn't begun because a camera still sees the darts of the turn before. */
  waitsForDarts: number | null;
  /** People throw for the bull: there is no game then. */
  bull: Bull | null;
  /** Without a game: what the setup of the next one begins with, after somebody went back to it from the throw for the bull. */
  setup: GameSnapshot["config"] | null;
  /** The game as the server last sent it (without queued commands). */
  game: GameState | null;
  /** The last error the server sent, cleared after a few seconds. */
  error: string | null;
  /** Throws, visits and Nexts on their way, in order: sent but not yet seen applied, or kept while offline. */
  pending: readonly PendingEntry[];
  /**
   * Sends a throw, visit or Next through the queue: now when connected, otherwise once the connection is back.
   * False when the queue is full (see queueFull): the command is not taken.
   */
  queue: (command: QueueInput, expect: Expect) => boolean;
  /** MAX_QUEUED commands are waiting: no more until some have been sent. */
  queueFull: boolean;
  /**
   * The game as it will be once the queue is applied, and where the next queued command goes. Read at the
   * moment of the call, so commands queued one right after another (two darts a detector saw in one frame)
   * each get their own position. `seq`: the last state the server sent. Null before the first state.
   */
  ahead: () => Ahead | null;
  /** The same while people throw for the bull: where a dart goes that a camera sees now. Null otherwise. */
  forBull: () => Pick<Ahead, "expect" | "seq" | "testEvening"> | null;
  /** Which turn it is in `ahead`: false without a game, null before the first state, when nobody knows yet. */
  turn: () => string | false | null;
  /** Takes back the last queued command if it was never sent (undo while offline). */
  unqueueLast: () => QueuedCommand | null;
  dropped: Dropped | null;
  /** The darts that waited for a connection and were refused, also by an answer that isn't an error, as a camera gets. */
  notAdded: NotAdded | null;
  /** The page has said that for long enough. */
  saidNotAdded: () => void;
  /** How often the server refused a correction, because it was another dart by then. */
  dartsChanged: number;
  /** How often the server refused an undo (see UNDO), because the game had gone on by then. */
  undosRefused: number;
  /** `quiet`: no message when it can't be sent, for something the user didn't do. */
  send: (command: ClientMessageInput, quiet?: boolean) => void;
}

/** Sees what goes over the connection. Must stay the same object: another one means a new connection. */
export interface RoomObserver {
  sent: (command: QueuedCommand) => void;
  received: (message: ServerMessage) => void;
}

function wsUrl(): string {
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
}

/**
 * At most this many commands wait at once. The server remembers the last 128 ops of a game, so every op
 * in a queue (and the one each was queued after) can still be recognised when it arrives.
 */
export const MAX_QUEUED = 100;
/**
 * A dead connection (Wi-Fi gone, a stalled access point) can look open for half a minute. While the page
 * is visible the client pings every few seconds, and a socket whose ping has gone unanswered for
 * SILENCE_LIMIT_MS counts as lost. Hidden pages do not ping: browsers run their timers about once a
 * minute, and measuring from the last message heard would then drop healthy connections.
 */
const PING_EVERY_MS = 4000;
const SILENCE_LIMIT_MS = 8000;
/** After the page was hidden (a phone screen off), a pong normally comes back within a second: wait less. */
const WAKE_LIMIT_MS = 3000;
/**
 * A WebSocket that hasn't opened by then is given up and tried again. A handshake a network drops never
 * fails on its own (the browser waits for TCP to give up, minutes later), so without this the page would
 * say "connecting" all that time. The limit grows with each attempt in a row (10, 20, then 30 s), so a
 * link whose handshake is merely slow (pub Wi-Fi, weak mobile signal) still gets through.
 */
const CONNECT_LIMIT_MS = 10_000;
const CONNECT_LIMIT_MAX_MS = 30_000;

/** The server checks at most this many ops from a hello's pending list. */
const PENDING_IN_HELLO = 64;

/** Between two homes each one can have such a turn: the last one that was played at this board. */
function fourthAt({ game, fourthDarts }: StateMessage, board: number | undefined) {
  if (!game) return undefined;
  const { config, summary } = game;
  const count = config.players.length;
  const boardAt = (turn: number) =>
    config.boards?.[(((summary.currentPlayer - (summary.turnIndex - turn)) % count) + count) % count];
  return fourthDarts?.find((f) => boardAt(f.turn) === board);
}

/** A `match` this soon after coming in is about what was so already: the server sends it at once. */
const JUST_CAME_MS = 500;

/** The id of every undo, to know the answer to one. */
export const UNDO = "undo";
/** The id of what somebody pressed while people throw for the bull. When that is over by now, the screen says enough. */
export const BULL = "bull";

/** A random op id. crypto.randomUUID only exists on HTTPS pages, and Knurl also runs over plain HTTP. */
export const newOp = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(16).padStart(2, "0")).join("");

/** Joins a room with a role and keeps the connection alive. */
export function useRoom(code: string, role: Role, observer?: RoomObserver): RoomConnection {
  const valid = RoomCodeSchema.safeParse(code).success;
  const [status, setStatus] = useState<ConnectionStatus>(valid ? "connecting" : "no-room");
  const [move, setMove] = useState<Move | null>(null);
  // `at`: the same text again begins again.
  const [notice, setNotice] = useState<{ text: string; at: number } | null>(() => {
    const at = Date.now();
    const text = arrivedIn(code, at);
    return text ? { text, at } : null;
  });
  const tell = useCallback((text: string) => setNotice({ text, at: Date.now() }), []);
  const [guest, setGuest] = useState<RoomConnection["guest"]>(null);
  const [denied, setDenied] = useState<Denied | null>(null);
  const boardsRef = useRef<RoomConnection["boards"]>(null);
  /** Another number begins another connection. */
  const [joins, setJoins] = useState(0);
  const rejoin = useCallback(() => {
    setStatus("connecting");
    setJoins((n) => n + 1);
  }, []);
  const [behind, setBehind] = useState(false);
  const [twoHomes, setTwoHomes] = useState(false);
  const [waiting, setWaiting] = useState<RoomConnection["waiting"]>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [testEvening, setTestEvening] = useState(false);
  const [fourthDart, setFourthDart] = useState<number | null>(null);
  const [fourthHit, setFourthHit] = useState<Segment | null>(null);
  const [dartsOut, setDartsOut] = useState<number | null>(null);
  const [waitsForDarts, setWaitsForDarts] = useState<number | null>(null);
  const [board, setBoard] = useState<number | undefined>(undefined);
  const boardRef = useRef<number | undefined>(undefined);
  const [boards, setBoards] = useState<RoomConnection["boards"]>(null);
  const [waitsForNext, setWaitsForNext] = useState<number | null>(null);
  const [held, setHeld] = useState<StateMessage["held"] | null>(null);
  const [bull, setBull] = useState<Bull | null>(null);
  const bullRef = useRef<Bull | null>(null);
  const [setup, setSetup] = useState<RoomConnection["setup"]>(null);
  const [dartsLeft, setDartsLeft] = useState(false);
  const testRef = useRef(false);
  const [clientId, setClientId] = useState<string | null>(null);
  const [snapshot, setSnapshotState] = useState<GameSnapshot | null>(null);
  const snapshotRef = useRef<GameSnapshot | null>(null);
  const seqRef = useRef(0);
  const setSnapshot = useCallback((s: GameSnapshot | null) => {
    snapshotRef.current = s;
    setSnapshotState(s);
  }, []);
  // `at` makes a repeated message a new state, so its timer restarts.
  const [error, setError] = useState<{ message: string; at: number } | null>(null);
  // What a page from before an update could not send comes back after the reload (see keptQueue).
  const [kept] = useState<readonly PendingEntry[]>(() => (valid ? keptQueue(code) : []));
  const [pending, setPending] = useState<readonly PendingEntry[]>(kept);
  const [dropped, setDropped] = useState<Dropped | null>(null);
  const [notAdded, setNotAdded] = useState<NotAdded | null>(null);
  const saidNotAdded = useCallback(() => setNotAdded(null), []);
  const [dartsChanged, setDartsChanged] = useState(0);
  const [undosRefused, setUndosRefused] = useState(0);
  const ws = useRef<WebSocket | null>(null);
  // The socket handlers need the queue as it is now, not as it was when they were created.
  const pendingRef = useRef<readonly PendingEntry[]>(kept);
  // Commands go out only once the server has sent this connection its state (and said what it already has).
  const synced = useRef(false);
  // After a rate-limited reply, everything waits for one resend of the whole queue, in order.
  const holding = useRef(false);

  const commit = useCallback((next: readonly PendingEntry[]) => {
    pendingRef.current = next;
    setPending(next);
  }, []);

  /** Sends every queued command in order; the server skips any it already applied. */
  const flush = useCallback(() => {
    const socket = ws.current;
    holding.current = false;
    if (!socket || socket.readyState !== WebSocket.OPEN || !synced.current) return;
    for (const e of pendingRef.current) {
      socket.send(JSON.stringify(e.command));
      observer?.sent(e.command);
    }
    if (pendingRef.current.some((e) => !e.sent)) commit(pendingRef.current.map((e) => ({ ...e, sent: true })));
  }, [commit, observer]);

  useEffect(() => {
    if (!valid) return;
    let stopped = false;
    let retries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let resend: ReturnType<typeof setTimeout> | undefined;
    let pinger: ReturnType<typeof setInterval> | undefined;
    let pingNow: ((limit?: number) => void) | null = null;
    /** The connection is gone: show it, keep queuing, and try again soon. */
    const lost = (socket: WebSocket) => {
      if (ws.current !== socket) return;
      clearInterval(pinger);
      synced.current = false;
      if (stopped) return;
      setStatus("reconnecting");
      clearTimeout(timer);
      timer = setTimeout(connect, Math.min(10_000, 500 * 2 ** retries++));
    };
    /** Gives up on a socket at once; a dead link would take long to finish a close handshake. */
    const drop = (socket: WebSocket) => {
      socket.onclose = null;
      socket.onmessage = null;
      socket.close();
      lost(socket);
    };
    const connect = () => {
      const socket = new WebSocket(wsUrl());
      ws.current = socket;
      synced.current = false;
      // Runs from the oldest ping still without an answer; any message from the server answers it.
      let deadline: ReturnType<typeof setTimeout> | undefined;
      let cameAt = 0;
      let me: string | null = null;
      const key = matchKey(code);
      let goesTo: Move | null = null;
      /** Not while something waits here: the server has to say first what happens with it. */
      const go = () => {
        if (!goesTo || pendingRef.current.length > 0) return;
        stopped = true;
        clearInterval(pinger);
        clearTimeout(resend);
        socket.onmessage = null;
        socket.close();
        setMove(goesTo);
        setStatus("moving");
      };
      const ping = (limit = SILENCE_LIMIT_MS) => {
        if (socket.readyState !== WebSocket.OPEN || document.visibilityState !== "visible") return;
        socket.send(JSON.stringify({ type: "ping" }));
        // On waking, a deadline left from before the page was hidden is replaced by the shorter one.
        if (limit !== SILENCE_LIMIT_MS) clearTimeout(deadline);
        else if (deadline !== undefined) return;
        deadline = setTimeout(() => drop(socket), limit);
      };
      pingNow = ping;
      // `retries` counts the attempts since the last welcome.
      const opening = setTimeout(
        () => {
          if (socket.readyState === WebSocket.CONNECTING) drop(socket);
        },
        Math.min(CONNECT_LIMIT_MAX_MS, CONNECT_LIMIT_MS * (retries + 1)),
      );
      socket.onopen = () => {
        clearTimeout(opening);
        clearInterval(pinger);
        pinger = setInterval(ping, PING_EVERY_MS);
        // Only sent commands can have been applied; the rest are simply sent after joining.
        const ops = pendingRef.current
          .filter((e) => e.sent)
          .slice(-PENDING_IN_HELLO)
          .map((e) => e.command.op);
        socket.send(
          JSON.stringify({
            type: "hello",
            protocol: PROTOCOL_VERSION,
            room: code,
            role,
            moves: true,
            games: GAME_NAMES,
            ...(ops.length && { pending: ops }),
            ...(key && { key }),
          }),
        );
      };
      socket.onmessage = (e: MessageEvent<string>) => {
        clearTimeout(deadline);
        deadline = undefined;
        const parsed = parseServerMessage(e.data);
        if (!parsed.ok) return;
        const m = parsed.value;
        observer?.received(m);
        if (m.type === "welcome") {
          retries = 0;
          cameAt = Date.now();
          me = m.clientId;
          setClientId(m.clientId);
          // The server says it again when it is still so.
          setBehind(false);
          boardRef.current = m.board;
          if (m.board !== undefined) {
            keepBoard(code, m.board);
            matchKeyWorks(code);
          } else if (key && m.twoHomes) {
            dropMatchKey(code);
            if (matchKey(code)) return rejoin();
            const home = homeOf(code);
            // At its own board the first home always gets another one, in its own room.
            if (home && knownBoard(code) === 1) goesTo = { room: home, text: "Going to the match room…" };
            else keepBoard(code, null);
          }
          setBoard(m.board);
          setTwoHomes(m.twoHomes !== undefined);
          setStatus("open");
        } else if (m.type === "members") {
          setMembers(m.members);
          boardsRef.current = m.boards ?? null;
          setBoards(boardsRef.current);
          setGuest(m.guest ?? null);
          setWaiting(m.waiting ?? null);
          const no = m.members.find((x) => x.clientId === me)?.denied;
          if (!no) setDenied(null);
          else {
            const { wait, ...rest } = no;
            setDenied({ ...rest, until: Date.now() + wait });
          }
          testRef.current = m.testEvening === true;
          setTestEvening(testRef.current);
        } else if (m.type === "state") {
          // Commands this state includes leave the queue in the same render, so nothing shows twice.
          const done = new Set(m.applied);
          const cmd = m.cause?.command;
          if (cmd && (cmd.type === "throw" || cmd.type === "visit" || cmd.type === "takeout") && cmd.op)
            done.add(cmd.op);
          if (done.size) commit(pendingRef.current.filter((x) => !done.has(x.command.op)));
          seqRef.current = m.seq;
          setSnapshot(m.game);
          bullRef.current = m.game ? null : (m.bull ?? null);
          setBull(bullRef.current);
          setSetup(m.game ? null : (m.setup ?? null));
          const fourth = fourthAt(m, boardRef.current);
          setFourthDart(m.fourthDart ?? fourth?.turn ?? null);
          setFourthHit(fourth?.dart.segment ?? null);
          setWaitsForNext(m.waitsForNext ?? null);
          setHeld(m.held ?? null);
          setDartsLeft(boardRef.current !== undefined && m.dartsLeft?.includes(boardRef.current) === true);
          setDartsOut(m.dartsOut ?? null);
          setWaitsForDarts(m.waitsForDarts ?? null);
          if (!synced.current) {
            synced.current = true;
            if (pendingRef.current.length > 0) commit(pendingRef.current.map((x) => ({ ...x, waited: true as const })));
            flush();
          }
        } else if (m.type === "match") {
          if (m.room === code && m.key) {
            // Somebody said yes.
            keepMatchKey(code, m.key);
            rejoin();
          } else {
            goesTo = moveFor(m, code, role, Date.now() - cameAt < JUST_CAME_MS);
            setBehind(staysBehind(m, code, boardRef.current));
          }
        } else if (m.type === "board.out") {
          const here = boardRef.current;
          const text =
            here !== undefined && m.by === here
              ? tookOutText(m.role, boardsRef.current, here)
              : outText(m.role, boardsRef.current, here);
          if (text) tell(text);
        } else if (m.type === "board.kept") {
          if (boardRef.current !== undefined) tell(keptText(m.theirs, boardsRef.current, boardRef.current));
        } else if (
          m.type === "pong" ||
          m.type === "video.signal" ||
          m.type === "count.offered" ||
          m.type === "count.pair" ||
          m.type === "count.signal"
        ) {
          // A pong is only a sign of life, and the others aren't about the game.
        } else if (m.type === "ack") {
          if (m.result === "late") {
            const refused = pendingRef.current.filter((x) => x.command.op === m.op);
            setNotAdded((before) => notAddedAfter(before, refused));
          }
          commit(pendingRef.current.filter((x) => x.command.op !== m.op));
        } else {
          const i = m.id === undefined ? -1 : pendingRef.current.findIndex((x) => x.command.op === m.id);
          if (m.code === "rate-limited" && (i >= 0 || m.id === undefined)) {
            // Not refused, only too fast: keep the queue and send it again in a moment (ops make that safe).
            // Replies to the rest of this burst are about the same thing, so they wait for the resend too.
            holding.current = true;
            clearTimeout(resend);
            resend = setTimeout(flush, 1000);
            return;
          }
          // A reply about a queued command while holding is part of the burst being resent: no news yet.
          if (i >= 0 && holding.current) return;
          // The page says it where the dart is.
          if (m.code === "no-such-dart") return setDartsChanged((n) => n + 1);
          if (m.code === "game-moved" && m.id === BULL) return;
          if (m.code === "game-moved" && m.id === UNDO) return setUndosRefused((n) => n + 1);
          setError({ message: m.message, at: Date.now() });
          if (i >= 0) {
            // Everything queued after a refused command was made on top of it, so it goes too.
            const refused = pendingRef.current.slice(i);
            setDropped({ commands: refused.map((x) => x.command), message: m.message });
            setNotAdded((before) => notAddedAfter(before, refused));
            commit(pendingRef.current.slice(0, i));
          }
        }
        go();
      };
      socket.onclose = (e) => {
        synced.current = false;
        if (stopped) return;
        if (e.code === CLOSE_CODES.noRoom) return setStatus("no-room");
        if (e.code === CLOSE_CODES.matchOver) {
          forgetMatch(code);
          const back = wayBack(code);
          setMove(back);
          return setStatus(back ? "moving" : "match-over");
        }
        if (e.code === CLOSE_CODES.roomFull) return setStatus("room-full");
        if (e.code === CLOSE_CODES.outdated) {
          // This page is about to be reloaded: keep what it could not send for the new one.
          keepQueue(code, pendingRef.current);
          return setStatus("outdated");
        }
        lost(socket);
      };
    };
    // The browser knows first when the network goes away or comes back.
    const onOffline = () => {
      const socket = ws.current;
      if (socket && socket.readyState <= WebSocket.OPEN) drop(socket);
    };
    const onOnline = () => {
      const socket = ws.current;
      if (socket && socket.readyState <= WebSocket.OPEN) return;
      clearTimeout(timer);
      retries = 0;
      connect();
    };
    // Back in view: check the connection at once rather than at the next tick.
    const onVisible = () => {
      if (document.visibilityState === "visible") pingNow?.(WAKE_LIMIT_MS);
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(resend);
      clearInterval(pinger);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      ws.current?.close();
    };
  }, [code, role, valid, commit, flush, setSnapshot, observer, joins, rejoin, tell]);

  // Read once on start (a state initialiser must stay pure); from here on it lives in memory.
  useEffect(() => forgetKeptQueue(code), [code]);

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 4000);
    return () => clearTimeout(t);
  }, [error]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), ARRIVED_MS);
    return () => clearTimeout(t);
  }, [notice]);

  const send = useCallback((command: ClientMessageInput, quiet = false) => {
    const socket = ws.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(command));
    // Never drop a command silently: say it was not sent (the screens also disable input until connected).
    else if (!quiet)
      setError({ message: "Not sent: not connected to the room yet. Try again in a moment.", at: Date.now() });
  }, []);

  const queue = useCallback<RoomConnection["queue"]>(
    (command, expect) => {
      // Without a board nobody knows for whom it is.
      if (snapshotRef.current?.config.boards && boardRef.current === undefined) return false;
      if (pendingRef.current.length >= MAX_QUEUED) return false;
      const op = newOp();
      // Chained to the command before it in the queue, so a refusal there refuses this one too.
      const before = pendingRef.current.at(-1)?.command.op;
      const entry: PendingEntry = {
        command: { ...command, id: op, op, expect: { ...expect, ...(before && { after: before }) } },
        sent: false,
      };
      commit([...pendingRef.current, entry]);
      const socket = ws.current;
      if (socket?.readyState === WebSocket.OPEN && synced.current && !holding.current) {
        socket.send(JSON.stringify(entry.command));
        observer?.sent(entry.command);
        commit(pendingRef.current.map((e) => (e === entry ? { ...e, sent: true } : e)));
      }
      return true;
    },
    [commit, observer],
  );

  const ahead = useCallback(() => {
    const s = snapshotRef.current;
    if (!s) return null;
    const { game } = withPending(
      s,
      pendingRef.current.map((e) => e.command),
      boardRef.current,
    );
    return {
      ...{ game, expect: expectFrom(s.id, game), seq: seqRef.current, testEvening: testRef.current },
      away: isAway(game, boardRef.current),
    };
  }, []);

  const forBull = useCallback(() => {
    const b = bullRef.current;
    if (!b) return null;
    const expect = { game: b.id, turn: b.round, darts: 0 };
    return { expect, seq: seqRef.current, testEvening: testRef.current };
  }, []);

  const turn = useCallback(() => {
    const now = ahead();
    if (!now) return seqRef.current > 0 ? false : null;
    return !now.game.finished && `${now.expect.game} ${now.expect.turn}`;
  }, [ahead]);

  const unqueueLast = useCallback(() => {
    const last = pendingRef.current.at(-1);
    if (!last || last.sent) return null;
    commit(pendingRef.current.slice(0, -1));
    return last.command;
  }, [commit]);

  const game = useMemo(() => (snapshot ? windowState(fromSnapshot(snapshot)) : null), [snapshot]);
  return {
    status,
    move,
    notice: notice?.text ?? null,
    tell,
    guest,
    denied,
    rejoin,
    behind,
    twoHomes,
    waiting,
    clientId,
    members,
    testEvening,
    snapshot,
    board,
    boards,
    waitsForNext,
    held,
    bull,
    setup,
    dartsLeft,
    fourthDart,
    fourthHit,
    dartsOut,
    waitsForDarts,
    game,
    error: error?.message ?? null,
    pending,
    queue,
    queueFull: pending.length >= MAX_QUEUED,
    ahead,
    forBull,
    turn,
    unqueueLast,
    dropped,
    notAdded,
    saidNotAdded,
    dartsChanged,
    undosRefused,
    send,
  };
}
