import { GameCommandSchema } from "@knurl/protocol";
import type { QueuedCommand } from "./pending";

/**
 * A phone's queued commands, kept across the reload Knurl asks for after an update. A page from before
 * the update can't send them to the new server, but the reloaded page can: they are still valid commands,
 * and their op and expected position keep them from being applied twice or in the wrong place.
 */
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const key = (room: string) => `knurl.queue.${room.toUpperCase()}`;

function session(): Store | null {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}

/** Saves the queue for the reload; nothing when it is empty. */
export function keepQueue(
  room: string,
  entries: readonly { command: QueuedCommand; sent: boolean }[],
  store: Store | null = session(),
): void {
  if (entries.length === 0 || !store) return;
  try {
    store.setItem(key(room), JSON.stringify(entries.map((e) => ({ command: e.command, sent: e.sent }))));
  } catch {
    // Storage full or blocked: the queue is lost with the reload, as before.
  }
}

/** The queue a page saved before its reload, without anything that isn't a valid queued command. */
export function keptQueue(room: string, store: Store | null = session()): { command: QueuedCommand; sent: boolean }[] {
  let raw: unknown;
  try {
    raw = JSON.parse(store?.getItem(key(room)) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((e: { command?: unknown; sent?: unknown }) => {
    const parsed = GameCommandSchema.safeParse(e?.command);
    if (!parsed.success) return [];
    const c = parsed.data;
    if ((c.type !== "throw" && c.type !== "visit" && c.type !== "takeout") || !c.op || !c.expect) return [];
    return [{ command: { ...(e.command as QueuedCommand) }, sent: e.sent === true }];
  });
}

/** Deletes the saved queue once the reloaded page has it. */
export function forgetKeptQueue(room: string, store: Store | null = session()): void {
  try {
    store?.removeItem(key(room));
  } catch {
    // Nothing to delete.
  }
}
