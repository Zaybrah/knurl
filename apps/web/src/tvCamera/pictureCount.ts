/** Counts the new pictures in a video, to see that it stands still. */
export interface PictureCount {
  /** Only goes up with a new picture. Null in a browser that has no way to count them. */
  now(): number | null;
  stop(): void;
}

/**
 * Firefox counts only the pictures of files, and says 0 for a camera or a connection. There every picture is counted as it
 * comes, which also works while the video can't be seen. The video's own clock won't do: it runs on while the picture is
 * frozen.
 */
export function countPictures(video: HTMLVideoElement): PictureCount {
  const canCall = typeof video.requestVideoFrameCallback === "function";
  const own = () =>
    typeof video.getVideoPlaybackQuality === "function"
      ? video.getVideoPlaybackQuality().totalVideoFrames
      : ((video as { webkitDecodedFrameCount?: number }).webkitDecodedFrameCount ?? 0);
  let called = 0;
  let handle = 0;
  const wait = () => {
    handle = video.requestVideoFrameCallback(() => {
      called++;
      if (own() === 0) wait();
    });
  };
  if (canCall) wait();
  return {
    now: () => own() + called || (canCall ? 0 : null),
    stop: () => {
      if (canCall) video.cancelVideoFrameCallback(handle);
    },
  };
}
