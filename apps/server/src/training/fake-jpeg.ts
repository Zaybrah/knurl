/** For tests: a file with the structure of a JPEG. There is no picture in it that can be shown. */
export function segment(marker: number, content: string | Uint8Array): Buffer {
  const body = Buffer.from(content as Uint8Array);
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

interface FakeJpeg {
  frame?: number;
  /** Segments right after the start. */
  extra?: Buffer[];
  scans?: number[][];
  betweenScans?: Buffer;
  after?: string;
}

export function fakeJpeg(width: number, height: number, o: FakeJpeg = {}): Buffer {
  const { frame = 0xc0, extra = [], scans = [[1, 2, 3, 0xff, 0x00, 4]], betweenScans, after = "" } = o;
  const size = Buffer.from([8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...extra,
    segment(0xdb, Buffer.alloc(65, 1)),
    segment(frame, size),
    segment(0xc4, Buffer.alloc(20, 1)),
    ...scans.flatMap((scan, i) => [
      ...(i > 0 && betweenScans ? [betweenScans] : []),
      segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
      Buffer.from(scan),
    ]),
    Buffer.from([0xff, 0xd9]),
    Buffer.from(after, "latin1"),
  ]);
}
