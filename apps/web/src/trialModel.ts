import type { Model } from "./whichModel";

/**
 * A model that is only a trial, for a phone that the owner of the server asks for it, or null when there is none. Then
 * nothing of it shows, and a phone that tried one forgets that. See docs/self-hosting.md. The browser tests put one in the
 * page before it loads: no address or setting does that.
 */
export const TRIAL: Model | null = (globalThis as { knurlTrial?: Model }).knurlTrial ?? null;
