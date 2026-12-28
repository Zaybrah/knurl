import { SEGMENT_PATTERN, type Segment } from "@knurl/rules";
import { z } from "zod";
import { sha256 } from "../lock";
import type { Source, Turn } from "../format";

export const segment = z.custom<Segment>((v) => typeof v === "string" && SEGMENT_PATTERN.test(v), "not a segment");

/** The turns in a fixed order, whatever order they had in the file. */
export function sourceOf(name: string, boardIsKnown: boolean, turns: Turn[]): Source {
  const sorted = turns.toSorted((a, b) => (a.id < b.id ? -1 : 1));
  return { name, boardIsKnown, turns: sorted, fingerprint: sha256(JSON.stringify(sorted)) };
}
