import { gameState, type GameLog } from "@knurl/rules";
import type { z } from "zod";
import {
  ClientMessageSchema,
  ServerMessageSchema,
  type ClientMessage,
  type GameSnapshot,
  type ServerMessage,
} from "./schemas";

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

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
  return { ok: false, error: issue ? `${issue.path.join(".") || "message"}: ${issue.message}` : "Invalid message" };
}

export const parseClientMessage = (raw: string): Parsed<ClientMessage> => parse(ClientMessageSchema, raw);
export const parseServerMessage = (raw: string): Parsed<ServerMessage> => parse(ServerMessageSchema, raw);

/** The wire form of a game: its log plus a few derived fields for simple consumers. */
export function toSnapshot(id: string, log: GameLog): GameSnapshot {
  const s = gameState(log);
  return {
    id,
    config: s.log.config,
    turns: s.log.turns,
    summary: {
      turnIndex: s.turnIndex,
      currentPlayer: s.currentPlayer,
      round: s.round,
      turnClosed: s.turnClosed,
      finished: s.finished,
      winner: s.winner,
      scores: s.kind === "x01" ? s.remaining : s.points,
    },
  };
}

/** Turns a snapshot back into a log for the rules engine. */
export function fromSnapshot(snapshot: GameSnapshot): GameLog {
  return { config: snapshot.config, turns: snapshot.turns };
}
