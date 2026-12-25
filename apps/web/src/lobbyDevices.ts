import type { CameraStatus, Member } from "@knurl/protocol";
import { useEffect, useRef, useState } from "react";
import { isIdle, savesPictures } from "./components/Bars";

/** More don't fit on a TV. */
export const MAX_ENTRIES = 8;
/** Someone who walks past the board doesn't change what the TV says. */
const LOST_MS = 5000;
/** During a game everyone stands in front of the board after each turn, to take the darts out. */
export const LOST_IN_GAME_MS = 10_000;

/** What the lobby says about one device, or about several that are the same. */
export interface Entry {
  key: string;
  role: Member["role"];
  title: string;
  line: string;
  /** People should notice this line. */
  ink: boolean;
  /** It saves pictures that people can get in, so all of its line has to be readable. */
  saves: boolean;
  devices: number;
}

/** For one, and for more. */
type Line = [one: string, more: string];
const CAMERA_LINE: Record<CameraStatus, { line: Line; ink?: true }> = {
  watching: { line: ["Counts darts once a game starts", "Count darts once a game starts"] },
  "no-board": { line: ["Can't see the board", "Can't see the board"], ink: true },
  starting: { line: ["Getting ready", "Getting ready"] },
  error: { line: ["Not working. Check the phone.", "Not working. Check the phones."], ink: true },
};
/** It isn't sure which number is the 20. */
const CHECK_PHONE: Line = ["Not counting yet. Check the phone.", "Not counting yet. Check the phones."];
/** On a test evening, in place of the first one: people enter the darts then. */
const ONLY_WATCHES: Line = ["Only watches", "Only watch"];
const IDLE: Line = ["Doesn't count darts by itself", "Don't count darts by themselves"];
const SAVES: Line = [
  "Saves pictures of the board. You can get in them.",
  "Save pictures of the board. You can get in them.",
];
const ROLE: Record<Member["role"], { names: Line; line: Line }> = {
  camera: { names: ["Camera", "cameras"], line: ["Camera", "Cameras"] },
  remote: { names: ["Remote", "remotes"], line: ["Enters the darts", "Enter the darts"] },
  scoreboard: { names: ["Scoreboard", "scoreboards"], line: ["Shows the score", "Show the score"] },
};
const ORDER = [
  ONLY_WATCHES[0],
  ...[...Object.values(CAMERA_LINE).map((c) => c.line), CHECK_PHONE, IDLE, SAVES].map(([one]) => one),
  ...Object.values(ROLE).map((r) => r.line[0]),
];

/** `shown`: which status to show for a camera (see useShownCameras). */
function about(m: Member, shown: CameraStatus | undefined, testEvening: boolean): { line: Line; ink: boolean } {
  if (savesPictures(m)) return { line: SAVES, ink: true };
  if (m.camera?.doubtsTwenty) return { line: CHECK_PHONE, ink: true };
  if (m.role === "camera" && shown === "watching" && testEvening) return { line: ONLY_WATCHES, ink: false };
  if (m.role === "camera" && shown) return { line: CAMERA_LINE[shown].line, ink: CAMERA_LINE[shown].ink ?? false };
  return { line: isIdle(m) ? IDLE : ROLE[m.role].line, ink: false };
}

/**
 * The devices in a room for the TV's list, without the TV itself. The same ones are one entry, so the list grows with
 * the kinds of devices. One with a name of its own has its own entry, at the end. `more`: how many devices don't fit.
 */
export function lobbyEntries(
  others: readonly Member[],
  shown: (m: Member) => CameraStatus | undefined,
  testEvening: boolean,
): { entries: Entry[]; more: number } {
  const groups = new Map<string, Member[]>();
  for (const m of others) {
    const key = m.name ? m.clientId : `${m.role} ${about(m, shown(m), testEvening).line[0]}`;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  const all = [...groups].map(([key, members]): Entry & { place: number } => {
    const [first] = members as [Member];
    const { line, ink } = about(first, shown(first), testEvening);
    const { names } = ROLE[first.role];
    const devices = members.length;
    return {
      ...{ key, role: first.role, ink, saves: savesPictures(first), devices },
      title: first.name ?? (devices > 1 ? `${devices} ${names[1]}` : names[0]),
      line: line[devices > 1 ? 1 : 0],
      place: ORDER.indexOf(line[0]) + (first.name ? ORDER.length : 0),
    };
  });
  all.sort((a, b) => a.place - b.place);
  // One place is for the TV itself.
  if (all.length < MAX_ENTRIES) return { entries: all, more: 0 };
  // Whoever can get in a picture has to be able to read it, so those stay.
  const last = [...all].reverse().sort((a, b) => Number(a.saves) - Number(b.saves));
  const hidden = new Set(last.slice(0, all.length - (MAX_ENTRIES - 2)));
  return {
    entries: all.filter((e) => !hidden.has(e)),
    more: [...hidden].reduce((sum, e) => sum + e.devices, 0),
  };
}

/** The status to show for each camera: one that loses the board keeps the status it had for a few seconds. */
export function useShownCameras(members: readonly Member[], lostMs = LOST_MS): (m: Member) => CameraStatus | undefined {
  const [shown, setShown] = useState<ReadonlyMap<string, CameraStatus>>(new Map());
  const next = new Map(
    members.flatMap(({ clientId, camera }) => {
      const before = shown.get(clientId);
      return camera ? [[clientId, (camera.status === "no-board" && before) || camera.status] as const] : [];
    }),
  );
  if (next.size !== shown.size || [...next].some(([id, s]) => shown.get(id) !== s)) setShown(next);
  const lost = members
    .filter((m) => m.camera?.status === "no-board" && next.get(m.clientId) !== "no-board")
    .map((m) => m.clientId)
    .join(" ");
  const since = useRef(new Map<string, number>());
  useEffect(() => {
    const ids = lost === "" ? [] : lost.split(" ");
    const now = performance.now();
    since.current = new Map(ids.map((id) => [id, since.current.get(id) ?? now]));
    const [first] = [...since.current].sort((a, b) => a[1] - b[1]);
    if (!first) return;
    const timer = setTimeout(() => setShown((s) => new Map(s).set(first[0], "no-board")), lostMs - (now - first[1]));
    return () => clearTimeout(timer);
  }, [lost, lostMs]);
  return (m) => next.get(m.clientId);
}

/** Which cameras haven't been sure for a while where the 20 is. A phone that someone is putting straight isn't news. */
export function useDoubtsTwenty(members: readonly Member[], ms: number): (m: Member) => boolean {
  const [long, setLong] = useState<ReadonlySet<string>>(new Set());
  const doubting = members
    .filter((m) => m.camera?.doubtsTwenty)
    .map((m) => m.clientId)
    .join(" ");
  // The next doubt of the same phone isn't a long one yet.
  const still = [...long].filter((id) => doubting.split(" ").includes(id));
  if (still.length !== long.size) setLong(new Set(still));
  const since = useRef(new Map<string, number>());
  useEffect(() => {
    const now = performance.now();
    const ids = doubting === "" ? [] : doubting.split(" ");
    since.current = new Map(ids.map((id) => [id, since.current.get(id) ?? now]));
    const timers = [...since.current].map(([id, at]) =>
      setTimeout(() => setLong((s) => new Set([...s, id])), ms - (now - at)),
    );
    return () => timers.forEach(clearTimeout);
  }, [doubting, ms]);
  return (m) => still.includes(m.clientId);
}
