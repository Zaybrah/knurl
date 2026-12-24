import { homeOnly, MAX_SDP } from "@knurl/protocol";
import type { Link } from "./tvCamera";

/** The most that goes to the screen. A board that stands still takes much less. */
const MAX_BITS_PER_SECOND = 1_000_000;
/** A phone that hasn't found all of its addresses by then sends the ones it has. */
const GATHER_MS = 2000;
/** A connection often comes back by itself. */
const GONE_MS = 5000;

/** All in one message: every address the browser gives is in the description when this is done. */
export function gathered(pc: RTCPeerConnection): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    const timer = setTimeout(resolve, GATHER_MS);
    pc.addEventListener("icegatheringstatechange", () => {
      if (pc.iceGatheringState !== "complete") return;
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Sends this stream straight to one screen. No server helps to connect, and only addresses that work inside a home are
 * given or used. A VPN can still make two homes into one.
 */
export function videoLink(stream: MediaStream, { up, lost }: { up: () => void; lost: () => void }): Link {
  const pc = new RTCPeerConnection({ iceServers: [] });
  const sender = pc.addTrack(stream.getVideoTracks()[0]!, stream);
  let gone: ReturnType<typeof setTimeout> | undefined;
  pc.addEventListener("iceconnectionstatechange", () => {
    clearTimeout(gone);
    if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") up();
    if (pc.iceConnectionState === "failed") lost();
    if (pc.iceConnectionState === "disconnected") gone = setTimeout(lost, GONE_MS);
  });
  const set = (change: Partial<RTCRtpEncodingParameters>) => {
    const parameters = sender.getParameters();
    // Not every browser has these before it is connected. Without them the video still works.
    if (!parameters.encodings?.length) return;
    for (const encoding of parameters.encodings) Object.assign(encoding, change);
    sender.setParameters(parameters).catch(() => undefined);
  };
  return {
    async offer() {
      await pc.setLocalDescription(await pc.createOffer());
      await gathered(pc);
      const sdp = homeOnly(pc.localDescription!.sdp);
      // The server closes a connection that sends too much at once, and the darts go over that one.
      if (sdp.length > MAX_SDP) throw new RangeError("The offer is too long");
      return sdp;
    },
    async answered(sdp) {
      await pc.setRemoteDescription({ type: "answer", sdp: homeOnly(sdp) });
      set({ maxBitrate: MAX_BITS_PER_SECOND });
    },
    sending: (on) => set({ active: on }),
    async sent() {
      let pictures: number | null = null;
      (await pc.getStats()).forEach((s: { type: string; framesSent?: number; framesEncoded?: number }) => {
        if (s.type === "outbound-rtp") pictures = s.framesSent ?? s.framesEncoded ?? null;
      });
      return pictures;
    },
    close() {
      clearTimeout(gone);
      pc.close();
    },
  };
}
