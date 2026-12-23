/** Markers that hold the picture itself: tables, the frame, the scans. Everything else can hold hidden data. */
const TABLES = new Set([0xc4, 0xdb, 0xdd]);
/** Baseline, extended and progressive: the only kinds browsers make and read. */
const FRAMES = new Set([0xc0, 0xc1, 0xc2]);
const SCAN = 0xda;
const END = 0xd9;

/**
 * The same picture without anything hidden in the file: no camera data or location (EXIF), no comments, and nothing
 * after the end. Null when it isn't a whole JPEG. It looks at the file's structure only; it doesn't decode the picture.
 */
export function cleanJpeg(file: Uint8Array): { data: Buffer; width: number; height: number } | null {
  if (file[0] !== 0xff || file[1] !== 0xd8) return null;
  const parts: Uint8Array[] = [file.subarray(0, 2)];
  let size: { width: number; height: number } | null = null;
  let scans = 0;
  let at = 2;
  for (;;) {
    if (file[at] !== 0xff) return null;
    // Any number of 0xff may come before a marker.
    while (file[at + 1] === 0xff) at++;
    const marker = file[at + 1];
    if (marker === undefined) return null;
    if (marker === END) {
      if (!size || scans === 0) return null;
      parts.push(Uint8Array.of(0xff, END));
      return { data: Buffer.concat(parts), ...size };
    }
    const length = (file[at + 2]! << 8) | file[at + 3]!;
    // Also NaN, past the end of the file.
    if (!(length >= 2) || at + 2 + length > file.length) return null;
    let end = at + 2 + length;
    if (FRAMES.has(marker)) {
      if (size || length < 8) return null;
      size = { height: (file[at + 5]! << 8) | file[at + 6]!, width: (file[at + 7]! << 8) | file[at + 8]! };
      if (size.width === 0 || size.height === 0) return null;
    } else if (marker === SCAN) {
      if (!size) return null;
      scans++;
      // The picture's data goes on to the next marker; 0xff00 and the restart markers are part of it.
      while (end < file.length) {
        if (file[end] === 0xff && file[end + 1] !== 0 && !(file[end + 1]! >= 0xd0 && file[end + 1]! <= 0xd7)) break;
        end++;
      }
    } else if (!TABLES.has(marker)) {
      // Application data and comments go; any other marker has no place in such a file.
      if (!((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe)) return null;
      at = end;
      continue;
    }
    parts.push(file.subarray(at, end));
    at = end;
  }
}
