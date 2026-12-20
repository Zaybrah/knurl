import { describe, expect, it } from "vitest";
import { gitVersion } from "./gitVersion";

const SHA = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";
const files = (f: Record<string, string>) => (path: string) => f[path] ?? null;

describe("gitVersion", () => {
  it("reads a branch's commit from its ref file", () => {
    expect(gitVersion(files({ HEAD: "ref: refs/heads/main\n", "refs/heads/main": `${SHA}\n` }))).toBe("1a2b3c4");
  });

  it("falls back to packed-refs, as a shallow clone keeps it", () => {
    const packed = [
      "# pack-refs with: peeled fully-peeled sorted",
      `ffffffffffffffffffffffffffffffffffffffff refs/heads/other`,
      `${SHA} refs/heads/main`,
      `eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee refs/tags/v1`,
      `^dddddddddddddddddddddddddddddddddddddddd`,
      "",
    ].join("\n");
    expect(gitVersion(files({ HEAD: "ref: refs/heads/main", "packed-refs": packed }))).toBe("1a2b3c4");
    expect(gitVersion(files({ HEAD: "ref: refs/heads/main", "packed-refs": packed.replace(/\n/g, "\r\n") }))).toBe(
      "1a2b3c4",
    );
  });

  it("uses a detached HEAD's commit directly", () => {
    expect(gitVersion(files({ HEAD: `${SHA}\n` }))).toBe("1a2b3c4");
  });

  it("gives up without HEAD, without the ref, or on anything that is not a commit", () => {
    expect(gitVersion(files({}))).toBeNull();
    expect(gitVersion(files({ HEAD: "ref: refs/heads/main" }))).toBeNull();
    expect(gitVersion(files({ HEAD: "ref: refs/heads/main", "packed-refs": `${SHA} refs/heads/other` }))).toBeNull();
    expect(gitVersion(files({ HEAD: "not a commit" }))).toBeNull();
    expect(
      gitVersion(files({ HEAD: "ref: refs/heads/../../etc/passwd", "refs/heads/../../etc/passwd": SHA })),
    ).toBeNull();
  });
});
