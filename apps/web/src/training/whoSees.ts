import { YES_TEXT, type Told } from "@knurl/protocol/training";
import { useEffect, useState } from "react";

/**
 * The AI services that the owner of this server lets look at pictures and logs, as he named them: "One and Another". Null when
 * he named none. Then the texts say that he can show them to others.
 */
export type Ai = string | null;

/** What a page tells before a yes, to send along with that. With the names that stood there, and not those of later. */
export const toldWith = (ai: Ai): Told => ({ text: YES_TEXT, ai });

/** Last in every text about deleting. */
export const copiesStay = (ai: Ai): string =>
  ai === null ? "Copies that others have aren't deleted." : `Copies at ${ai} aren't deleted.`;

/** The same for several yeses, of which each can have named others. */
export const allCopiesStay = (ais: readonly Ai[]): string => [...new Set(ais.map(copiesStay))].join(" ");

const GIVE_UP_MS = 8000;
let asked: Promise<Ai> | null = null;
/** Without an answer the texts for a server without names are right too: they promise less. The next time it asks again. */
export const whoSees = (): Promise<Ai> =>
  (asked ??= (async () => {
    try {
      const signal = AbortSignal.timeout(GIVE_UP_MS);
      const res = await fetch("/api/training/who-sees", { cache: "no-store", signal });
      const { ai } = (await res.json()) as { ai?: unknown };
      if (!res.ok || ai === undefined) throw new Error("no answer");
      return typeof ai === "string" && ai !== "" ? ai : null;
    } catch {
      asked = null;
      return null;
    }
  })());

/** Undefined until it's known: nobody may say yes to a text that changes. */
export function useWhoSees(): Ai | undefined {
  const [ai, setAi] = useState<Ai | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void whoSees().then((next) => live && setAi(next));
    return () => {
      live = false;
    };
  }, []);
  return ai;
}
