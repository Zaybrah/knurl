import { crc32 } from "node:zlib";

/** A file that is too large to have in memory at once. Its size and checksum come before it, so they are known first. */
export interface Streamed {
  size: number;
  crc: number;
  read: () => AsyncIterable<Uint8Array>;
}

export interface ZipEntry {
  name: string;
  data: Uint8Array | Streamed;
}

/** What fits in a plain ZIP. Anything larger needs another format, which not every program opens. */
export const ZIP_MAX_BYTES = 4_000_000_000;
export const ZIP_MAX_ENTRIES = 65_000;

/** Days before 1980 don't exist in a ZIP. Every file gets the same date: when they were made is in the lists. */
const DATE = (1 << 5) | 1;
const UTF8 = 0x0800;

/**
 * A ZIP as a stream, one file or a part of one in memory at a time. Nothing is compressed: pictures already are. Names must be unique,
 * and have forward slashes.
 */
export async function* zip(entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>): AsyncGenerator<Buffer> {
  const directory: Buffer[] = [];
  let at = 0;
  for await (const { name, data } of entries) {
    const path = Buffer.from(name, "utf8");
    const { size, crc } = data instanceof Uint8Array ? { size: data.length, crc: crc32(data) } : data;
    // What the file's own header and the one in the directory have in common.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(UTF8, 2);
    common.writeUInt16LE(DATE, 8);
    common.writeUInt32LE(crc, 10);
    common.writeUInt32LE(size, 14);
    common.writeUInt32LE(size, 18);
    common.writeUInt16LE(path.length, 22);
    yield Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), common, path]);
    if (data instanceof Uint8Array) yield Buffer.from(data.buffer, data.byteOffset, data.length);
    else {
      let sent = 0;
      for await (const part of data.read()) {
        sent += part.length;
        yield Buffer.from(part.buffer, part.byteOffset, part.length);
      }
      // The rest of the ZIP would be read from the wrong place. Broken off, everyone sees that it isn't whole.
      if (sent !== size) throw new Error("A file changed during the download");
    }
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(at, 10);
    directory.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00", "latin1"), common, rest, path]));
    at += 30 + path.length + size;
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(directory.length, 8);
  end.writeUInt16LE(directory.length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(at, 16);
  yield Buffer.concat([list, end]);
}
