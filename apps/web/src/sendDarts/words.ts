import { turnOfPlace } from "@knurl/protocol/board-session";
import { clock } from "../clock";
import { LinkError, linkProblem } from "../training/link";
import { TrainingError } from "../training/trainingApi";
import type { Trouble } from "./session";

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
export const counts = (places: readonly string[]) => ({
  photos: places.filter((p) => p.startsWith("photo-")).length,
  turns: new Set(places.flatMap((p) => turnOfPlace(p)?.turn ?? [])).size,
  ofTurns: places.filter((p) => turnOfPlace(p) !== null).length,
});

/** "4 photos and the pictures of 5 turns". Null when there is nothing. */
export function whatOf(places: readonly string[]): string | null {
  const { photos, turns } = counts(places);
  const parts = [
    ...(photos > 0 ? [many(photos, "photo")] : []),
    ...(turns > 0 ? [`the pictures of ${many(turns, "turn")}`] : []),
  ];
  return parts.length === 0 ? null : parts.join(" and ");
}

/** "Sunday 3 January, 20:10" */
export const untilText = (at: number): string =>
  `${new Date(at).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }).replace(",", "")}, ${clock(at)}`;

export const TROUBLE: Record<Trouble, string> = {
  offline: "Not sent yet. It's kept on this phone, and goes when there's a connection and this page is open.",
  closed: "This was closed, so nothing new is saved. What you sent before is still there, and you can delete it here.",
  full: "This server has no room for more pictures now. Nothing new is saved.",
  enough: "That's enough for today. What you sent is saved.",
};

/** Why a yes didn't work. "closed": the link doesn't work any more, which has a page of its own. */
export function yesProblem(e: unknown, online: boolean): string {
  if (e instanceof LinkError) return linkProblem(e, online);
  const problem = e instanceof TrainingError ? e.problem : "failed";
  if (problem === "gone") return "closed";
  if (problem === "too-many") return "That's enough for today. Try again tomorrow.";
  if (problem === "full") return TROUBLE.full;
  if (problem === "refused") return "The owner of this server decides about this phone. Ask who sent you the link.";
  return linkProblem(new LinkError(problem === "offline" ? "no-answer" : "failed"), online);
}

export function deleteQuestion(places: readonly string[]): string {
  const { photos, ofTurns } = counts(places);
  const parts = [
    ...(photos > 0 ? [many(photos, "photo")] : []),
    ...(ofTurns > 0 ? [`${many(ofTurns, "picture")} with your darts`] : []),
  ];
  return `Delete ${parts.join(" and ") || "everything"} from the server? This can't be undone.`;
}
