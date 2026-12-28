import { BoardKeySchema } from "@knurl/protocol";

/**
 * What this browser knows about the rooms of matches between two homes. The key of a board: whoever has it scores for that
 * board, and each device has its own. Without storage it is only known as long as the page is open.
 */
const memory = new Map<string, string>();

function read(what: string, room: string): string | undefined {
  const name = `knurl.${what}.${room.toUpperCase()}`;
  try {
    return localStorage.getItem(name) ?? memory.get(name);
  } catch {
    return memory.get(name);
  }
}

function write(what: string, room: string, value: string | null): void {
  const name = `knurl.${what}.${room.toUpperCase()}`;
  if (value === null) memory.delete(name);
  else memory.set(name, value);
  try {
    if (value === null) localStorage.removeItem(name);
    else localStorage.setItem(name, value);
  } catch {
    // Private mode, or full.
  }
}

export const matchKey = (room: string) => read("key", room);
export function keepMatchKey(room: string, key: string): void {
  write("key", room, key);
  write("offer", room, null);
}

/**
 * The key doesn't work: somebody took this device out, it made way for newer ones, or it was never one. Then the one from
 * before that counts again, if there is one.
 */
export function dropMatchKey(room: string): void {
  write("key", room, read("before", room) ?? null);
  write("before", room, null);
}
/** The server knows it, so the one from before isn't needed any more. */
export const matchKeyWorks = (room: string) => write("before", room, null);

/** A key for the board of its own home, for a phone that moved along. It can stand at the other board, so somebody says first. */
export const offeredKey = (room: string) => read("offer", room);
export const offerKey = (room: string, key: string) => write("offer", room, key);

/** Where the server said that this device is with its key. */
export const knownBoard = (room: string) => Number(read("board", room) ?? 0) || undefined;
export const keepBoard = (room: string, board: number | null) =>
  write("board", room, board === null ? null : `${board}`);

/** The own room of this home, for the way back. The server never says which one it is. */
export const homeOf = (room: string) => read("home", room);
export const keepHome = (room: string, home: string) => write("home", room, home);

/** The link for the other home. The server shows it once, and they need it to find the games again: they can lose it. */
export const keptLink = (room: string) => read("link", room);
export const keepLink = (room: string, link: string) => write("link", room, link);

/** The match that somebody made here last. Another link can be joined while nobody has joined this one. */
export const ownMatch = () => read("own", "match");
export const keepOwnMatch = (room: string) => write("own", "match", room);

/**
 * The key that somebody scanned at a board: it stands behind the #, so no server or log ever sees it. Anybody can make such
 * an address, so the key that worked stays until the server knows this one.
 */
export function takeKeyFrom({ pathname, hash }: Pick<Location, "pathname" | "hash">): boolean {
  const room = /^\/r\/([A-Za-z0-9]{4,12})\/?$/.exec(pathname)?.[1];
  const key = BoardKeySchema.safeParse(hash.slice(1));
  if (!room || !key.success) return false;
  const [now, before] = [read("key", room), read("before", room)];
  keepMatchKey(room, key.data);
  if (now !== key.data) write("before", room, before ?? now ?? null);
  return true;
}

/** The match is over. The way back stays, for a screen that sleeps until tomorrow. */
export function forgetMatch(room: string): void {
  for (const what of ["key", "before", "offer", "link"]) write(what, room, null);
}
