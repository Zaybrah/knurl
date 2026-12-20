import { gameState, type GameLog } from "@knurl/rules";
import type { z } from "zod";
import {
  ClientMessageSchema,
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

/** The wire form of a game: its log plus a few derived fields for simple consumers. */
export function toSnapshot(id: string, log: GameLog): GameSnapshot {
  const s = gameState(log);
  return {
    id,
    // Games saved before matches existed have no legs field; they were single legs.
    config: { ...s.log.config, legs: s.legsToWin },
    turns: s.log.turns,
    summary: {
      turnIndex: s.turnIndex,
      currentPlayer: s.currentPlayer,
      round: s.round,
      turnClosed: s.turnClosed,
      finished: s.finished,
      winner: s.winner,
      scores: s.kind === "x01" ? s.remaining : s.points,
      legsToWin: s.legsToWin,
      leg: s.leg,
      legsWon: s.legsWon,
      legWinner: s.legWinner,
    },
  };
}

/** Turns a snapshot back into a log for the rules engine. */
export function fromSnapshot(snapshot: GameSnapshot): GameLog {
  return { config: snapshot.config, turns: snapshot.turns };
}
