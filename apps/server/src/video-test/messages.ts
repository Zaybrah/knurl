/** What a page of the test may send. */
export type Message =
  | { k: "hello"; role: "tv"; origin: string }
  | { k: "hello"; role: "phone"; code: string }
  | { k: "offer" | "answer"; sdp: string }
  | { k: "state"; result: string; why: string; ok: boolean; failed: boolean }
  | { k: "details"; text: string }
  | { k: "bye" | "ping" };

/** A message that is right in every part, with nothing else in it. Null for anything else, whatever comes in. */
export function readMessage(raw: string): Message | null {
  let m: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    m = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const text = (name: string, max: number) => {
    const v = m[name];
    return typeof v === "string" && v.length <= max ? v : null;
  };
  switch (m.k) {
    case "hello": {
      const origin = text("origin", 120);
      if (m.role === "tv" && origin && /^https?:\/\/[\w.:-]+$/.test(origin)) return { k: "hello", role: "tv", origin };
      const code = text("code", 6)?.toUpperCase();
      return m.role === "phone" && code ? { k: "hello", role: "phone", code } : null;
    }
    case "offer":
    case "answer": {
      const sdp = text("sdp", 15_000);
      return sdp === null ? null : { k: m.k, sdp: onlyHome(sdp) };
    }
    case "state": {
      const [result, why] = [text("result", 200), text("why", 500)];
      return result === null || why === null
        ? null
        : { k: "state", result, why, ok: m.ok === true, failed: m.failed === true };
    }
    case "details": {
      const details = text("text", 8000);
      return details === null ? null : { k: "details", text: details };
    }
    case "bye":
    case "ping":
      return { k: m.k };
    default:
      return null;
  }
}

const HOME =
  /^(10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|169\.254(\.\d{1,3}){2}|f[cd][0-9a-f]{2}:[0-9a-f:]+|[0-9a-f-]+\.local)$/i;

/**
 * Leaves out every address that doesn't only work inside a home. The pages do the same (see pages.ts), but someone can
 * change a page. Line by line, however the lines end: a browser takes them all.
 */
export function onlyHome(sdp: string): string {
  return sdp
    .split(/\r\n|\n|\r/)
    .filter((line) => {
      if (!/candidate:/i.test(line)) return true;
      const [, , proto, , address, , , type] = line.split(" ");
      return (
        line.startsWith("a=candidate:") && proto?.toLowerCase() === "udp" && type === "host" && HOME.test(address!)
      );
    })
    .map((line) => (/^\s*c=/i.test(line) ? "c=IN IP4 0.0.0.0" : line))
    .join("\r\n");
}
