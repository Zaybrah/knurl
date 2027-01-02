import { z } from "zod";

/** The pages a client error can come from, as route patterns: never the actual path with its room code. */
export const ROUTE_PATTERNS = [
  "/",
  "/join",
  "/privacy",
  "/training",
  "/training/phone",
  "/send-darts",
  "/camera-test",
  "/speed-test",
  "/computer-test",
  "/r/:code",
  "/r/:code/scoreboard",
  "/r/:code/remote",
  "/r/:code/camera",
  "/r/:code/stats/:id",
  "/r/:code/games",
  "/r/:code/games/:id",
  "/r/:code/two-homes/:role",
  "/m/:code",
  "other",
] as const;
export type RoutePattern = (typeof ROUTE_PATTERNS)[number];

/** The route pattern of a path in the web app. */
export function routePattern(pathname: string): RoutePattern {
  if (pathname === "/" || pathname === "") return "/";
  if (/^\/join\/?$/.test(pathname)) return "/join";
  if (/^\/privacy\/?$/.test(pathname)) return "/privacy";
  if (/^\/training\/?$/.test(pathname)) return "/training";
  if (/^\/training\/phone\/?$/.test(pathname)) return "/training/phone";
  if (/^\/send-darts\/?$/.test(pathname)) return "/send-darts";
  if (/^\/camera-test\/?$/.test(pathname)) return "/camera-test";
  if (/^\/speed-test\/?$/.test(pathname)) return "/speed-test";
  if (/^\/computer-test\/?$/.test(pathname)) return "/computer-test";
  if (/^\/r\/[^/]+\/?$/.test(pathname)) return "/r/:code";
  const screen = /^\/r\/[^/]+\/(scoreboard|remote|camera)\/?$/.exec(pathname);
  if (screen) return `/r/:code/${screen[1] as "scoreboard" | "remote" | "camera"}`;
  if (/^\/r\/[^/]+\/stats\/[^/]+\/?$/.test(pathname)) return "/r/:code/stats/:id";
  if (/^\/r\/[^/]+\/games\/?$/.test(pathname)) return "/r/:code/games";
  if (/^\/r\/[^/]+\/games\/[^/]+\/?$/.test(pathname)) return "/r/:code/games/:id";
  if (/^\/r\/[^/]+\/two-homes\/(scoreboard|remote|camera)\/?$/.test(pathname)) return "/r/:code/two-homes/:role";
  if (/^\/m\/[^/]+\/?$/.test(pathname)) return "/m/:code";
  return "other";
}

/**
 * Replaces room codes, player ids, game ids and player names in paths inside free text (an error message or
 * stack) with placeholders, so a report carries no personal data from the URL.
 */
export function scrubPaths(text: string): string {
  return (
    text
      .replace(/\/players\/[^/\s"'?#]+/g, "/players/:name")
      .replace(/\/stats\/[^/\s"'?#)]+/g, "/stats/:id")
      // Game ids are random, but a hand-typed one can be anything, a name included.
      .replace(/\/games\/[^/\s"'?#)]+/g, "/games/:id")
      .replace(/\/(r|rooms|m)\/[A-Za-z0-9]{4,12}(?=[/\s"'?#)]|$)/g, "/$1/:code")
      .replace(/\?[^\s"')]*/g, "")
      // Behind it can stand the link to a match, or the key of a board.
      .replace(/(\/[rm]\/:code[^\s"'?#)]*)#[^\s"')]*/g, "$1")
      // And here a link for a phone, or for sending darts.
      .replace(/(\/(?:send-darts|training\/phone)\/?)#[^\s"')]*/g, "$1")
  );
}

export const CLIENT_ERROR_LIMITS = { message: 500, stack: 2000, version: 64, userAgent: 300 } as const;

const capped = (max: number) => z.string().transform((s) => s.slice(0, max));

/** A client error report: what the web app sends to POST /api/client-errors. */
export const ClientErrorReportSchema = z.object({
  message: capped(CLIENT_ERROR_LIMITS.message),
  stack: capped(CLIENT_ERROR_LIMITS.stack).optional(),
  route: z.enum(ROUTE_PATTERNS).catch("other"),
  version: capped(CLIENT_ERROR_LIMITS.version),
});
export type ClientErrorReport = z.output<typeof ClientErrorReportSchema>;
