import { routePattern } from "@knurl/protocol";

// A broken render can repeat on every frame: report each distinct error once, and only a few per page.
const MAX_REPORTS = 5;
let sent = 0;
const seen = new Set<string>();

/** Sends an error to the server log: message, stack, route pattern and app version only. */
export function reportError(error: unknown, extraStack = "") {
  const e = error instanceof Error ? error : new Error(typeof error === "string" ? error : "Non-Error thrown");
  const stack = `${e.stack ?? ""}${extraStack}`;
  const key = `${e.message}\n${stack.slice(0, 300)}`;
  if (sent >= MAX_REPORTS || seen.has(key)) return;
  seen.add(key);
  sent++;
  const body = JSON.stringify({
    message: e.message.slice(0, 500),
    stack: stack.slice(0, 2000),
    route: routePattern(location.pathname),
    version: __KNURL_VERSION__,
  });
  // keepalive lets the report go out even when the page is reloading.
  fetch("/api/client-errors", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    keepalive: true,
  }).catch(() => {});
}

/** Reports uncaught errors and unhandled promise rejections. */
export function installErrorReporting() {
  window.addEventListener("error", (e) => reportError(e.error ?? e.message));
  window.addEventListener("unhandledrejection", (e) => reportError(e.reason));
}
