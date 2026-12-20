#!/usr/bin/env node
/**
 * OpenDartboard → Knurl bridge. Reads scores from an OpenDartboard station's WebSocket API and plays them
 * into a Knurl room as a camera, using the reference detector client.
 *
 *   node examples/opendartboard-bridge/bridge.mjs \
 *     --opendartboard ws://opendartboard.local:13520/scores \
 *     --knurl https://knurl.example --room K7QP2M
 *
 * See README.md. Node 22 or later, no dependencies.
 */
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { connectDetector } from "../detector/knurl-detector.mjs";

const SEGMENT = /^[SDT](?:[1-9]|1[0-9]|20)$/;

/**
 * One OpenDartboard score message, as Knurl sees it. OpenDartboard's `score` is "S1".."T20", "BULL" (the
 * inner bull, 50), "OUTER" (the outer bull, 25), "MISS", or "END" (the board is clear again: the darts
 * were taken out). Its `position` is in camera pixels, not board millimetres, so it isn't passed on.
 *
 * @returns {{ type: "dart", segment: string, confidence?: number } | { type: "takeout" } | null}
 */
export function translate(message) {
  const score = typeof message?.score === "string" ? message.score.trim().toUpperCase() : "";
  if (score === "END") return { type: "takeout" };
  const segment =
    score === "BULL" ? "DB" : score === "OUTER" ? "SB" : score === "MISS" || SEGMENT.test(score) ? score : null;
  if (segment === null) return null;
  const c = message.confidence;
  return { type: "dart", segment, ...(typeof c === "number" && c >= 0 && c <= 1 && { confidence: c }) };
}

/**
 * Runs the bridge until `close()`. Reconnects to OpenDartboard with backoff (its API leaves that to
 * clients); the Knurl side reconnects by itself.
 */
export function startBridge({ opendartboard, knurl, room, name = "OpenDartboard", log = () => {} }) {
  const detector = connectDetector({
    server: knurl,
    room,
    name,
    source: "opendartboard",
    log: (l) => log(`knurl: ${l}`),
  });
  let socket = null;
  let closed = false;
  let retry = 0;

  // "END" comes whenever the board turns clear, also when nothing was scored (on start, or after darts
  // that bounced out). A takeout then would end a visit with no darts and pass the player by, so it only
  // goes on when Knurl's current visit has darts.
  const visitHasDarts = () => {
    if (detector.pendingDarts > 0) return true;
    const last = detector.game?.turns.at(-1);
    return last !== undefined && (Array.isArray(last) ? last.length > 0 : true);
  };

  function onScore(raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return log(`opendartboard: not JSON, ignored: ${String(raw).slice(0, 80)}`);
    }
    const event = translate(message);
    if (!event) return log(`opendartboard: unknown score ${JSON.stringify(message?.score)}, ignored`);
    if (event.type === "takeout") {
      if (!visitHasDarts()) return log("opendartboard: board clear, but this visit has no darts: no takeout sent");
      log("opendartboard: darts out");
      return detector.takeout();
    }
    log(`opendartboard: ${message.score} -> ${event.segment}`);
    detector.dart(event.segment, event.confidence === undefined ? {} : { confidence: event.confidence });
  }

  function connect() {
    socket = new WebSocket(opendartboard);
    socket.onopen = () => {
      retry = 0;
      log(`opendartboard: connected to ${opendartboard}`);
    };
    socket.onmessage = (e) => onScore(String(e.data));
    socket.onclose = () => {
      if (closed) return;
      const delay = Math.min(10_000, 500 * 2 ** retry++);
      log(`opendartboard: disconnected; trying again in ${delay / 1000} s`);
      setTimeout(() => !closed && connect(), delay);
    };
    socket.onerror = () => {};
  }
  connect();

  return {
    detector,
    close() {
      closed = true;
      socket?.close();
      detector.close();
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values } = parseArgs({
    options: {
      opendartboard: { type: "string", default: "ws://opendartboard.local:13520/scores" },
      knurl: { type: "string" },
      room: { type: "string" },
      name: { type: "string", default: "OpenDartboard" },
    },
  });
  if (!values.knurl || !values.room) {
    console.error(
      "Usage: node bridge.mjs --knurl <Knurl server URL> --room <room code> [--opendartboard ws://<pi>:13520/scores] [--name <shown on the TV>]",
    );
    process.exit(2);
  }
  const bridge = startBridge({ ...values, log: (l) => console.log(`[bridge] ${l}`) });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => (bridge.close(), process.exit(0)));
}
