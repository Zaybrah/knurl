import type { FastifyReply, FastifyRequest } from "fastify";
import { VISITORS_KEPT_MS } from "./training-store";

/**
 * A phone's key, for when the browser has thrown away what the page stored: Safari does that after a week without a visit.
 * Without its key a phone can't stop or delete anything any more. This is no way in: it only gives the page its key back,
 * and everything else takes that in a header. So another site can do nothing with it.
 */
const NAME = "knurl-phone";
const ABOUT = "Path=/api/training; HttpOnly; Secure; SameSite=Strict";

/** `age`: how long ago the last picture was made. The cookie goes when that one does. */
export function giveCookie(reply: FastifyReply, key: string, age = 0): void {
  const seconds = Math.floor((VISITORS_KEPT_MS - age) / 1000);
  void reply.header("set-cookie", `${NAME}=${key}; Max-Age=${seconds}; ${ABOUT}`);
}

export function clearCookie(reply: FastifyReply): void {
  void reply.header("set-cookie", `${NAME}=; Max-Age=0; ${ABOUT}`);
}

export function keyInCookie(req: FastifyRequest): string | null {
  const all = (req.headers.cookie ?? "").split(";").map((c) => c.trim());
  return all.find((c) => c.startsWith(`${NAME}=`))?.slice(NAME.length + 1) ?? null;
}

/**
 * Whether a page of this server asks. SameSite=Strict isn't enough: another part of the same domain is the same site.
 * Older browsers don't say where a request comes from, but they do name the page's address with a POST.
 */
export function isOwnPage(req: FastifyRequest): boolean {
  const from = req.headers["sec-fetch-site"];
  if (from !== undefined) return from === "same-origin";
  try {
    return new URL(req.headers.origin ?? "").host === req.host;
  } catch {
    return false;
  }
}
