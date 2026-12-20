#!/usr/bin/env node
/**
 * Plays darts into a Knurl room from the keyboard or a pipe, one per line:
 *
 *   node examples/detector/cli.mjs http://localhost:8080 K7QP2M "Test rig"
 *   T20
 *   S5
 *   takeout
 *
 * Lines are a segment (S1-S20, D1-D20, T1-T20, SB, DB, MISS, case-insensitive; 25 and 50 for the bulls)
 * or "takeout". Ends when the input ends and everything was applied: with exit code 0 when every dart and
 * takeout was scored, 1 when some were not (no game in the room, or refused), or when the room can't be joined.
 */
import { createInterface } from "node:readline";
import { connectDetector } from "./knurl-detector.mjs";

const [server, room, name = "Test detector"] = process.argv.slice(2);
if (!server || !room) {
  console.error("Usage: node cli.mjs <server URL> <room code> [name]");
  process.exit(2);
}

const say = (line) => console.log(`[knurl] ${line}`);
const detector = connectDetector({
  server,
  room,
  name,
  source: "cli",
  log: say,
  onState(game) {
    if (!game) return say("No game yet: start one on the TV or a phone");
    const s = game.summary;
    const player = game.config.players[s.currentPlayer];
    if (s.finished) return say(`Game over: ${game.config.players[s.winner]} won`);
    say(`${player} to throw (score ${s.scores[s.currentPlayer]})${s.turnClosed ? ", visit done" : ""}`);
  },
});

const ALIASES = { 25: "SB", 50: "DB", BULL: "DB", OUT: "takeout", TAKEOUT: "takeout" };
const lines = createInterface({ input: process.stdin });
for await (const raw of lines) {
  const word = raw.trim().toUpperCase();
  if (!word) continue;
  const value = ALIASES[word] ?? word;
  try {
    if (value === "takeout") detector.takeout();
    else detector.dart(value);
  } catch (e) {
    say(e.message);
  }
}
// Input ended: wait for everything to be applied (or refused), then leave.
const wait = setInterval(() => {
  if (detector.stopped) {
    clearInterval(wait);
    process.exit(1);
  }
  if (detector.pending === 0) {
    clearInterval(wait);
    detector.close();
    if (detector.dropped > 0) {
      say(`${detector.dropped} not scored`);
      process.exitCode = 1;
    }
  }
}, 100);
