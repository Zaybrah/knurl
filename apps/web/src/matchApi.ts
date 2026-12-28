import type { Role } from "@knurl/protocol";

/** What the server says about a match between two homes. Keys and links only go in the body, never in an address. */
export type Refusal =
  "playing" | "joined" | "same-name" | "not-here" | "closed" | "gone" | "busy" | "off" | "offline" | "failed";
export class MatchError extends Error {
  constructor(readonly why: Refusal) {
    super(why);
  }
}

export interface AtMatch {
  board: number;
  names: [string, string | null];
  playing: boolean;
  /** It may only throw. */
  guest?: true;
  /** The device that the first home let in at the other board. */
  letIn?: { id: string; role: Role };
}

const REASONS: readonly string[] = ["playing", "joined", "same-name", "not-here", "closed", "off"] satisfies Refusal[];
const is = (e: unknown, ...why: Refusal[]) => e instanceof MatchError && why.includes(e.why);
/** The server said that it has no matches. Not when it can't be reached. */
export const isOff = (e: unknown) => is(e, "off");
export const isGone = (e: unknown) => is(e, "gone");

async function ask<T>(path: string, body: object): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/matches${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new MatchError("offline");
  }
  if (res.status === 204) return undefined as T;
  if (res.ok) return (await res.json()) as T;
  const { reason } = (await res.json().catch(() => ({}))) as { reason?: string };
  if (reason && REASONS.includes(reason)) throw new MatchError(reason as Refusal);
  throw new MatchError(res.status === 404 ? "gone" : res.status === 429 ? "busy" : "failed");
}

/** `stays`: only a new link, and nobody goes to the room of the match. */
export const makeMatch = (home: string, name: string, stays = false) =>
  ask<{ room: string; key: string; link: string }>("", { home, name, ...(stays && { stays }) });
/** The match that this home has. */
export interface OwnMatch {
  room: string;
  names: [string, string | null];
}
export const ownMatchAt = (home: string) => ask<OwnMatch | { room?: undefined }>("/own", { home });
export interface LookedAt {
  /** Of the first board, and of the other one once somebody has joined. */
  name: string;
  other?: string;
  joined: boolean;
  closed: boolean;
}
export const lookAtMatch = (room: string, link: string) => ask<LookedAt>("/look", { room, link });

/** Slow enough for the server's limit, and nobody waits for it at the board. */
export const LOOK_EVERY_MS = 4000;
/**
 * Asks until there is an answer: also when the server can't be reached for a while. `always`: and then goes on, to see what
 * changes. Gives back how to stop.
 */
export function lookUntil<T>(
  look: () => Promise<T>,
  found: (t: T) => void,
  failed: (e: unknown) => void,
  always = false,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const again = () => (timer = setTimeout(() => void next(), LOOK_EVERY_MS));
  const next = () =>
    look().then(
      (t) => {
        if (stopped) return;
        found(t);
        if (always) again();
      },
      (e: unknown) => {
        if (stopped) return;
        failed(e);
        if (!isGone(e) && !isOff(e)) again();
      },
    );
  void next();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
/** `leaves`: the match that this home made itself, and that nobody has joined. */
export const joinMatch = (room: string, link: string, name: string, leaves?: { room: string; key: string }) =>
  ask<{ key: string }>("/join", { room, link, name, ...(leaves && { leaves }) });
export const atMatch = (room: string, key: string) => ask<AtMatch>("/at", { room, key });
export const takeGuestOut = (room: string, key: string, guest: string) =>
  ask<{ is: "out" | "theirs" | "answered" }>("/out", { room, key, guest });
export const playAtHome = (room: string, key: string) => ask<void>("/home", { room, key });
export const backToMatch = (home: string) => ask<void>("/back", { home });
export const stopMatch = (room: string, key: string) => ask<void>("/stop", { room, key });

export const BETWEEN_GAMES = "You can do this between games.";
/** What a page says when it didn't work. */
export const refusal = (e: unknown): string => {
  switch (e instanceof MatchError ? e.why : "failed") {
    case "playing":
      return BETWEEN_GAMES;
    case "joined":
      return "Somebody has joined already.";
    case "same-name":
      return "The other board has that name already.";
    case "closed":
      return "The match room is closed.";
    case "busy":
      return "Too many tries from this network. Try again in a minute.";
    case "offline":
      return "Cannot reach the Knurl server. Check your connection and try again.";
    case "off":
      return "This server doesn't have playing from two homes turned on.";
    case "gone":
      return "This device isn't at a board of this match any more.";
    default:
      return "That didn't work. Try again.";
  }
};
