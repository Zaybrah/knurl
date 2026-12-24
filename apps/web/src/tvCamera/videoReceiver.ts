import { homeOnly, MAX_SDP } from "@knurl/protocol";
import { gathered } from "./videoLink";
import type { Receiver } from "./watching";

/** Asks the browser itself: the brand of a TV says nothing. */
export const canReceive = (): boolean =>
  typeof RTCPeerConnection === "function" && typeof RTCPeerConnection.prototype.createAnswer === "function";

/** Pictures shown so far. A browser that can't count them has only the video's clock, which also runs while it is frozen. */
function shownSoFar(video: HTMLVideoElement): number {
  const old = video as HTMLVideoElement & { webkitDecodedFrameCount?: number };
  if (typeof video.getVideoPlaybackQuality === "function") return video.getVideoPlaybackQuality().totalVideoFrames;
  return old.webkitDecodedFrameCount ?? video.currentTime;
}

/** Plays what a phone on the same home network sends, in this video element. No server helps to connect. */
export function videoReceiver(video: HTMLVideoElement): Receiver {
  const pc = new RTCPeerConnection({ iceServers: [] });
  pc.addEventListener("track", ({ track }) => {
    video.srcObject = new MediaStream([track]);
    // It has no sound, so a browser lets it start by itself. If it doesn't, no picture is counted, and that is handled.
    video.play().catch(() => undefined);
  });
  return {
    async answer(offer) {
      await pc.setRemoteDescription({ type: "offer", sdp: homeOnly(offer) });
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc);
      const sdp = homeOnly(pc.localDescription!.sdp);
      if (sdp.length > MAX_SDP) throw new RangeError("The answer is too long");
      return sdp;
    },
    pictures: () => (video.videoWidth > 0 ? shownSoFar(video) : 0),
    close() {
      pc.close();
      // Not the last picture, however short.
      video.srcObject = null;
    },
  };
}
