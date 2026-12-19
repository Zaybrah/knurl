/// <reference types="node" />
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";

// WOFF2 known-table tags, in the order the format's flags byte indexes them.
const KNOWN_TAGS = (
  "cmap head hhea hmtx maxp name OS/2 post cvt_ fpgm glyf loca prep CFF_ VORG EBDT EBLC gasp hdmx kern LTSH PCLT " +
  "VDMX vhea vmtx BASE GDEF GPOS GSUB EBSC JSTF MATH CBDT CBLC COLR CPAL SVG_ sbix acnt avar bdat bloc bsln cvar " +
  "fdsc feat fmtx fvar gvar hsty just lcar mort morx opbd prop trak Zapf Silf Glat Gloc Feat Sill"
)
  .split(" ")
  .map((t) => t.replace("_", " "));

/** Reads the Windows-platform name records of a WOFF2 font. */
function woff2Names(font: Buffer): Map<number, string> {
  let p = 48;
  const base128 = () => {
    let value = 0;
    for (;;) {
      const byte = font[p++]!;
      value = value * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
  };
  const tables: { tag: string; length: number }[] = [];
  for (let i = 0; i < font.readUInt16BE(12); i++) {
    const flags = font[p++]!;
    const tag = (flags & 0x3f) === 63 ? font.toString("latin1", p, (p += 4)) : KNOWN_TAGS[flags & 0x3f]!;
    const version = flags >> 6;
    let length = base128();
    const transformed = tag === "glyf" || tag === "loca" ? version === 0 : version !== 0;
    if (transformed) length = base128();
    tables.push({ tag, length });
  }
  const data = brotliDecompressSync(font.subarray(p, p + font.readUInt32BE(20)));
  let offset = 0;
  for (const t of tables) {
    if (t.tag === "name") {
      const name = data.subarray(offset, offset + t.length);
      const names = new Map<number, string>();
      const strings = name.readUInt16BE(4);
      for (let r = 0; r < name.readUInt16BE(2); r++) {
        const rec = 6 + r * 12;
        if (name.readUInt16BE(rec) !== 3) continue;
        const start = strings + name.readUInt16BE(rec + 10);
        const bytes = Buffer.from(name.subarray(start, start + name.readUInt16BE(rec + 8)));
        names.set(name.readUInt16BE(rec + 6), bytes.swap16().toString("utf16le"));
      }
      return names;
    }
    offset += t.length;
  }
  throw new Error("No name table");
}

describe("bundled Archivo font", () => {
  // SIL OFL 1.1 condition 2: every copy, subsets included, carries the copyright notice and the licence. App builds
  // ship the font on its own, so the full licence text lives in name ID 13 and must survive any re-subset
  // (pyftsubset drops it unless run with --name-IDs='*').
  const names = woff2Names(readFileSync(new URL("./fonts/archivo.woff2", import.meta.url)));

  it("keeps the copyright notice", () => {
    expect(names.get(0)).toContain("The Archivo Project Authors");
  });

  it("carries the full licence text and its URL", () => {
    const squash = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
    const licence = readFileSync(new URL("./fonts/OFL-Archivo.txt", import.meta.url), "utf8");
    expect(squash(names.get(13))).toBe(squash(licence));
    expect(names.get(14)).toMatch(/scripts\.sil\.org\/OFL|openfontlicense\.org/);
  });
});
