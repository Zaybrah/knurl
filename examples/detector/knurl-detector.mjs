/**
 * A small Knurl detector client: it joins a room as a `camera` and sends darts and takeouts the way
 * docs/protocol.md ("Writing a detector") asks. No dependencies: Node 22 or later, or a browser.
 *
 *   const detector = connectDetector({ server: "http://localhost:8080", room: "K7QP2M", name: "My rig" });
 *   detector.dart("T20", { x: 3.1, y: -99.4 });
 *   detector.takeout();
 */

/** The protocol version this client speaks. A server on another version closes with 4426. */
export const PROTOCOL_VERSION = 4;

/** Close codes after which reconnecting can't help. */
const FINAL = { 4404: "Room not found", 4426: "The server speaks another protocol version", 4429: "The room is full" };
const SEGMENT = /^(?:[SDT](?:[1-9]|1[0-9]|20)|SB|DB|MISS)$/;
const PING_EVERY_MS = 10_000;

/**
 * A new command id. crypto.getRandomValues works everywhere, unlike crypto.randomUUID, which browsers only
 * offer on https pages (a Knurl server on the home network is often plain http).
 */
function newOp() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * @param {object} options
 * @param {string} options.server  The Knurl server, such as "https://knurl.example" (http and https are turned into ws and wss).
 * @param {string} options.room    The room code shown on the TV.
 * @param {string} [options.name]  Shown on the TV, up to 40 characters.
 * @param {string} [options.source] Sent with each dart: which detector saw it.
 * @param {(snapshot: object | null) => void} [options.onState] Called with each new game snapshot.
 * @param {(line: string) => void} [options.log]
 */
export function connectDetector({
  server,
  room,
  name = "Detector",
  source = "detector",
  onState = () => {},
  log = () => {},
}) {
  const url = new URL("/ws", server.replace(/^http/, "ws"));
  /** The latest game snapshot from the server (null before a game is started). */
  let game = null;
  /** Events not yet turned into commands: they wait while a takeout is on its way (see pump). */
  const events = [];
  /** Commands sent (or to send once connected) that the server hasn't applied or refused yet, in order. */
  const inFlight = [];
  let socket = null;
  let closed = false;
  let retry = 0;
  let lastPong = 0;
  let pinger;
  let joined = false;
  /** A state has arrived since joining: until then `game` isn't known, so events wait. */
  let synced = false;
  /** Darts and takeouts that never reached a game: no game was started, or the server refused them. */
  let dropped = 0;
  /** Set when the client gave up for good (no such room, room full, another protocol version). */
  let stopped = null;

  const send = (m) => socket?.readyState === WebSocket.OPEN && socket.send(JSON.stringify(m));

  /**
   * Turns waiting events into commands. Each command says where it was made (`expect`): the game, the turn,
   * and the darts already in it, counting darts still on their way. After a takeout the next turn isn't
   * known for sure (Bob's 27 passes players who are out), so later events wait for the takeout's state.
   * Nothing is sent before the first state after joining: only then is the room's game known.
   */
  function pump() {
    while (synced && events.length > 0 && !inFlight.some((c) => c.type === "takeout")) {
      const e = events.shift();
      if (!game) {
        dropped++;
        log(
          `No game in the room: ${e.type === "dart" ? e.dart.segment : "takeout"} not scored. Start a game on the TV or a phone first.`,
        );
        continue;
      }
      const last = game.turns.at(-1);
      const darts = (Array.isArray(last) ? last.length : last.darts) + inFlight.length;
      const op = newOp();
      const after = inFlight.at(-1)?.op;
      const command = {
        type: e.type === "dart" ? "throw" : "takeout",
        id: op,
        op,
        ...(e.type === "dart" && { dart: e.dart, source }),
        expect: { game: game.id, turn: game.summary.turnIndex, darts, ...(after && { after }) },
      };
      inFlight.push(command);
      if (joined) send(command);
    }
  }

  /** The server applied (or had already applied) this op. Ops are applied in order. */
  function settled(op) {
    const i = inFlight.findIndex((c) => c.op === op);
    if (i >= 0) inFlight.splice(0, i + 1);
  }

  function onMessage(raw) {
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    switch (m.type) {
      case "welcome":
        retry = 0;
        joined = true;
        log(`Joined room ${m.room} as ${m.role}`);
        break;
      case "state":
        game = m.game;
        synced = true;
        // On join: drop what was applied while we were away, send the rest again in order.
        if (m.applied) {
          for (const op of m.applied) settled(op);
          for (const c of inFlight) send(c);
        }
        if (m.cause?.command.op) settled(m.cause.command.op);
        onState(game);
        pump();
        break;
      case "ack":
        settled(m.op);
        pump();
        break;
      case "pong":
        lastPong = Date.now();
        break;
      case "error": {
        const i = inFlight.findIndex((c) => c.op === m.id);
        if (i >= 0) {
          // Refused: the game moved on (game-moved) or the turn is over (turn-closed). Drop it; later
          // commands queued after it are refused by the server too.
          const [c] = inFlight.splice(i, 1);
          dropped++;
          log(`Refused ${c.type === "throw" ? c.dart.segment : "takeout"}: ${m.code} (${m.message})`);
          pump();
        } else log(`Error ${m.code}: ${m.message}`);
        break;
      }
    }
  }

  function connect() {
    joined = false;
    synced = false;
    socket = new WebSocket(url);
    socket.onopen = () => {
      lastPong = Date.now();
      // Ops sent before a disconnect may have been applied: the join state says which.
      const pending = inFlight.map((c) => c.op).slice(-64);
      send({
        type: "hello",
        protocol: PROTOCOL_VERSION,
        room,
        role: "camera",
        name,
        ...(pending.length && { pending }),
      });
      clearInterval(pinger);
      // Browsers can't send ping frames, and a socket on a lost Wi-Fi link can stay "open" for minutes.
      pinger = setInterval(() => {
        if (Date.now() - lastPong > 2 * PING_EVERY_MS) socket.close();
        else send({ type: "ping" });
      }, PING_EVERY_MS);
    };
    socket.onmessage = (e) => onMessage(String(e.data));
    socket.onclose = (e) => {
      clearInterval(pinger);
      joined = false;
      if (closed) return;
      if (FINAL[e.code]) {
        closed = true;
        stopped = FINAL[e.code];
        log(`${FINAL[e.code]} (${e.code}); giving up`);
        return;
      }
      const delay = Math.min(10_000, 500 * 2 ** retry++);
      log(`Disconnected (${e.code}); reconnecting in ${delay / 1000} s`);
      setTimeout(() => !closed && connect(), delay);
    };
    socket.onerror = () => {};
  }

  connect();

  return {
    /** A dart: segment in standard notation, optionally where it landed in board millimetres. */
    dart(segment, { x, y, confidence } = {}) {
      if (!SEGMENT.test(segment)) throw new Error(`Not a segment: ${segment}`);
      if ((x === undefined) !== (y === undefined)) throw new Error("x and y must be given together");
      const dart = { segment, ...(x !== undefined && { x, y }), ...(confidence !== undefined && { confidence }) };
      events.push({ type: "dart", dart });
      pump();
    },
    /** The darts were taken out of the board: the next player is up. */
    takeout() {
      events.push({ type: "takeout" });
      pump();
    },
    /** Darts and takeouts not yet applied by the server (or dropped). */
    get pending() {
      return events.length + inFlight.length;
    },
    /** Darts (not takeouts) not yet applied by the server. */
    get pendingDarts() {
      return events.filter((e) => e.type === "dart").length + inFlight.filter((c) => c.type === "throw").length;
    },
    /** Darts and takeouts that were not scored: sent with no game in the room, or refused by the server. */
    get dropped() {
      return dropped;
    },
    /** Why the client gave up for good, or null while it is connected or reconnecting. */
    get stopped() {
      return stopped;
    },
    /** The latest game snapshot, or null. */
    get game() {
      return game;
    },
    close() {
      closed = true;
      clearInterval(pinger);
      socket?.close();
    },
  };
}
