import { gameState, legWindow, type GameLog, type LegWindow } from "@knurl/rules";
import type { z } from "zod";
import {
  ClientMessageSchema,
  PROTOCOL_VERSION,
  ServerMessageSchema,
  type ClientMessage,
  type GameSnapshot,
  type ServerMessage,
} from "./schemas";

/** On failure, `id` is the request id from the raw message when it had a usable one, so errors can echo it. */
export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string; id?: string };

function parse<S extends z.ZodType>(schema: S, raw: string): Parsed<z.output<S>> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: "Message is not valid JSON" };
  }
  const r = schema.safeParse(json);
  if (r.success) return { ok: true, value: r.data };
  const issue = r.error.issues[0];
  const error = issue ? `${issue.path.join(".") || "message"}: ${issue.message}` : "Invalid message";
  const id = typeof json === "object" && json !== null ? (json as { id?: unknown }).id : undefined;
  return typeof id === "string" && id.length <= 64 ? { ok: false, error, id } : { ok: false, error };
}

export const parseClientMessage = (raw: string): Parsed<ClientMessage> => parse(ClientMessageSchema, raw);
export const parseServerMessage = (raw: string): Parsed<ServerMessage> => parse(ServerMessageSchema, raw);

/** The protocol version a raw hello asks for, or null when the message is not a hello. */
export function helloProtocol(raw: string): unknown {
  try {
    const m = JSON.parse(raw) as unknown;
    if (typeof m !== "object" || m === null || (m as { type?: unknown }).type !== "hello") return null;
    return (m as { protocol?: unknown }).protocol;
  } catch {
    return null;
  }
}

/** A hello from a client built for another protocol version: an old page that needs a reload. */
export function isOtherProtocolHello(raw: string): boolean {
  const v = helloProtocol(raw);
  return v !== null && v !== PROTOCOL_VERSION;
}

/** The wire form of a game: its current leg, what is needed from earlier legs, and a summary for simple consumers. */
export function toSnapshot(id: string, log: GameLog): GameSnapshot {
  const s = gameState(log);
  const w = legWindow(log);
  const legs: GameSnapshot["legs"] = [];
  for (const t of s.turns.slice(0, w.firstTurn)) {
    const leg = (legs[t.leg] ??= { winner: -1, turns: 0 });
    leg.turns++;
    if (t.legWinner !== null) leg.winner = t.legWinner;
  }
  return {
    id,
    // Games saved before matches existed have no legs field; they were single legs.
    config: { ...s.log.config, legs: s.legsToWin },
    firstTurn: w.firstTurn,
    turns: w.turns,
    legs,
    previous: w.previous,
    earlier: w.earlier,
    summary: {
      turnIndex: s.turnIndex,
      currentPlayer: s.currentPlayer,
      round: s.round,
      turnClosed: s.turnClosed,
      finished: s.finished,
      winner: s.winner,
      scores:
        s.kind === "x01"
          ? s.remaining
          : s.kind === "cricket"
            ? s.points
            : s.kind === "clock"
              ? s.next
              : s.kind === "checkout"
                ? s.made
                : s.scores,
      legsToWin: s.legsToWin,
      leg: s.leg,
      legsWon: s.legsWon,
      legWinner: s.legWinner,
    },
  };
}

/** Turns a snapshot back into the current leg for the rules engine (see windowState). */
export function fromSnapshot(snapshot: GameSnapshot): LegWindow {
  const legsWon = snapshot.config.players.map(() => 0);
  for (const l of snapshot.legs) legsWon[l.winner] = (legsWon[l.winner] ?? 0) + 1;
  return {
    config: snapshot.config,
    firstTurn: snapshot.firstTurn,
    leg: snapshot.legs.length,
    legsWon,
    turns: snapshot.turns,
    previous: snapshot.previous,
    earlier: snapshot.earlier,
  };
}
