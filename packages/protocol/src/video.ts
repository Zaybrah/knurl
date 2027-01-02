import { z } from "zod";

/**
 * What a camera phone and a screen tell each other to show the camera on the TV. The video itself goes straight from the
 * one to the other; only these messages pass through the server.
 */

/** Longer than any browser's, and with its line ends as JSON still under the server's limit of 16 KB for a message. */
export const MAX_SDP = 12_000;
/** A browser's have up to 140. Going through thousands of short ones takes a lot of memory. */
export const MAX_LINES = 1000;
/** A phone has one or two: Wi-Fi, and perhaps a cable or a VPN. */
const MAX_ADDRESSES = 16;

const isHomeIPv4 = (address: string) => {
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address)?.slice(1).map(Number);
  if (!parts || parts.some((n) => n > 255)) return false;
  const [a, b] = parts as [number, number];
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b < 32) || (a === 169 && b === 254);
};
/** `.local`: the made-up name that a browser gives when it hides the real address. */
const isHome = (address: string) =>
  isHomeIPv4(address) ||
  /^f[cd][0-9a-f]{2}:[0-9a-f:]{2,34}$/i.test(address) ||
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.local$/i.test(address);

const FINGERPRINT = /^a=fingerprint:[\w-]{1,12} [0-9a-f]{2}(:[0-9a-f]{2}){15,63}$/i;

/** The address in this line when it works inside a home and nowhere else, with nothing behind it; otherwise null. */
function homeCandidate(line: string): string | null {
  const parts = line.split(" ").slice(0, 8);
  const [name, component, protocol, priority, address, port, typ, type] = parts;
  const isRight =
    /^a=candidate:[\w+/]{1,32}$/.test(name!) &&
    /^[12]$/.test(component ?? "") &&
    protocol?.toLowerCase() === "udp" &&
    /^\d{1,10}$/.test(priority ?? "") &&
    /^\d{1,5}$/.test(port ?? "") &&
    typ === "typ" &&
    type === "host";
  return isRight && isHome(address!) ? parts.join(" ") : null;
}

/**
 * Leaves out every address that doesn't only work inside a home, so nobody outside it can get the picture and no address
 * on the internet is shared. The server does this and so do both pages, because someone can change a page. Line by line,
 * however the lines end: a browser takes them all.
 */
export function homeOnly(sdp: string): string {
  let addresses = 0;
  const lines = sdp.split(/\r\n|\n|\r/).flatMap((line): string[] => {
    if (!/^[vostcmba]=/.test(line)) return [];
    if (line === "a=end-of-candidates") return [line];
    if (/candidate/i.test(line)) {
      const home = homeCandidate(line);
      return home !== null && ++addresses <= MAX_ADDRESSES ? [home] : [];
    }
    if (line.startsWith("c=")) return ["c=IN IP4 0.0.0.0"];
    if (line.startsWith("a=rtcp:")) return ["a=rtcp:9 IN IP4 0.0.0.0"];
    if (line.startsWith("o=")) {
      const [, id, version] = /^o=\S+ (\d{1,20}) (\d{1,20}) /.exec(line) ?? [];
      return [`o=- ${id ?? 0} ${version ?? 0} IN IP4 127.0.0.1`];
    }
    // The colons of a fingerprint look like IPv6, but it is all pairs of two.
    if (line.startsWith("a=fingerprint:")) return FINGERPRINT.test(line) ? [line] : [];
    // In any other line a browser doesn't look for one.
    return /(\d{1,3}\.){3}\d|::|([0-9a-f]{1,4}:){3}/i.test(line) ? [] : [line];
  });
  return `${lines.join("\r\n")}\r\n`;
}

/** Counts without making anything of the lines. */
function hasTooManyLines(sdp: string): boolean {
  let lines = 1;
  for (let i = 0; i < sdp.length; i++) {
    const isEnd = sdp[i] === "\n" || (sdp[i] === "\r" && sdp[i + 1] !== "\n");
    if (isEnd && ++lines > MAX_LINES + 1) return true;
  }
  return false;
}

export const SdpSchema = z
  .string()
  .max(MAX_SDP)
  .refine((sdp) => !hasTooManyLines(sdp), "Too many lines")
  // Printable text and line ends.
  .regex(/^v=0[\r\n][\x20-\x7e\r\n]*$/)
  .transform(homeOnly)
  // Again: a short line can become a longer one.
  .refine((sdp) => sdp.length <= MAX_SDP, "Too long without its addresses");

/** Which try to connect this is about, so that an answer to an earlier one is ignored. */
export const CallSchema = z.string().regex(/^[A-Za-z0-9]{1,16}$/);

/** `offer`: how the phone wants to send. `stops`: why the pictures stop, before they do. `resumes`: they go on. */
export const FromCameraSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("offer"), call: CallSchema, sdp: SdpSchema }),
  z.object({ kind: z.literal("stops"), call: CallSchema, reason: z.enum(["slow", "no-board", "paused", "leg-over"]) }),
  z.object({ kind: z.literal("resumes"), call: CallSchema }),
]);
/**
 * `cant`: this browser can't show live video, or there is no room for it in this game. `shows`: whether the picture is on
 * the screen now; false when it was lost.
 */
export const FromScreenSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("answer"), call: CallSchema, sdp: SdpSchema }),
  z.object({ kind: z.literal("cant"), call: CallSchema, reason: z.enum(["unsupported", "no-room"]) }),
  z.object({ kind: z.literal("shows"), call: CallSchema, on: z.boolean() }),
]);
export const VideoSignalSchema = z.discriminatedUnion("kind", [
  ...FromCameraSchema.options,
  ...FromScreenSchema.options,
]);
export type VideoSignal = z.output<typeof VideoSignalSchema>;

/** Which of these a camera sends. The others come from a screen. */
export const isFromCamera = (data: VideoSignal): data is z.output<typeof FromCameraSchema> =>
  data.kind === "offer" || data.kind === "stops" || data.kind === "resumes";
