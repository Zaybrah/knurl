import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readLock, sha256 } from "./lock";

let root: string;
const hashes = [sha256("one photo"), sha256("another photo")];
const write = (lines: string, files: unknown = 2, folders: unknown = ["Kept-Apart"]) => {
  writeFileSync(join(root, "locked.sha256"), lines);
  writeFileSync(join(root, "settings.json"), `\uFEFF${JSON.stringify({ locked: { folders, files } })}`);
};

beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "knurl-lab-"))));
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("reads the list, as any program on Windows writes it", () => {
  write(`\uFEFF${hashes[0]}\r\n${hashes[1]!.toUpperCase()}\r\n\r\n`);
  expect(readLock(root)).toEqual({ folders: ["kept-apart"], files: new Set(hashes) });
  vi.stubEnv("KNURL_LAB", root);
  expect(readLock().files.size).toBe(2);
});

it("opens nothing without the whole list, and says why", () => {
  vi.stubEnv("KNURL_LAB", undefined);
  expect(() => readLock()).toThrow(
    "No photos can be opened, because the list of locked photos can't be used: KNURL_LAB",
  );
  expect(() => readLock(join(root, "elsewhere"))).toThrow("isn't there");
  expect(() => readLock(root)).toThrow("settings.json isn't there");
  write(hashes.join("\n"));
  rmSync(join(root, "locked.sha256"));
  expect(() => readLock(root)).toThrow("locked.sha256 isn't there");
  write("");
  expect(() => readLock(root)).toThrow("it has 0 files, and settings.json says 2");
  write(hashes[0]!);
  expect(() => readLock(root)).toThrow("it has 1 files, and settings.json says 2");
  // The same one twice doesn't make up for a line that is gone.
  write(`${hashes[0]}\n${hashes[0]}`);
  expect(() => readLock(root)).toThrow("it has 1 files, and settings.json says 2");
  write(`${hashes[0]}\n${hashes[1]!.slice(1)}`);
  expect(() => readLock(root)).toThrow("isn't a SHA-256");
});

it("doesn't take settings that lock nothing", () => {
  write("", 0);
  expect(() => readLock(root)).toThrow();
  write(hashes.join("\n"), 2, []);
  expect(() => readLock(root)).toThrow();
  write(hashes.join("\n"), 2, [""]);
  expect(() => readLock(root)).toThrow();
});

it("refuses a list in a repository, because it says something about private photos", () => {
  write(hashes.join("\n"));
  mkdirSync(join(root, ".git"));
  expect(() => readLock(root)).toThrow("is in a Git repository");
});
