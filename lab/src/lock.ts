import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

/**
 * Photos that still have to judge new models. That only works as long as nobody knows what goes wrong in them, and this app
 * shows just that. So it never opens them, also not when somebody asks for it.
 */
export interface Lock {
  /** Names of folders, in small letters. */
  folders: readonly string[];
  /** The SHA-256 of each file, for a copy in another folder. */
  files: ReadonlySet<string>;
}

const Settings = z.object({
  locked: z.object({ folders: z.array(z.string().min(1).toLowerCase()).min(1), files: z.int().positive() }),
});

export const sha256 = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

/**
 * What is locked, from the Lab's own folder: `locked.sha256` with a hash on each line, and `settings.json` with the names of
 * the folders and the number of hashes. It says something about private photos, so that folder is outside every repository.
 * Without a complete list nobody can tell whether a folder has copies of them, so then nothing opens.
 */
export function readLock(labFolder: string | undefined = process.env.KNURL_LAB): Lock {
  const refuse = (why: string): never => {
    throw new Error(`No photos can be opened, because the list of locked photos can't be used: ${why}.`);
  };
  if (!labFolder) return refuse("KNURL_LAB doesn't say which folder it is in");
  if (!existsSync(labFolder)) return refuse(`${labFolder} isn't there`);
  if (isInRepository(realpathSync.native(labFolder))) return refuse(`${labFolder} is in a Git repository`);
  const read = (file: string) => {
    const path = join(labFolder, file);
    return existsSync(path) ? readFileSync(path, "utf8").replace(/^\uFEFF/, "") : refuse(`${path} isn't there`);
  };
  const { locked } = Settings.parse(JSON.parse(read("settings.json")));
  const lines = read("locked.sha256")
    .split("\n")
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l !== "");
  if (!lines.every((l) => /^[0-9a-f]{64}$/.test(l))) return refuse("locked.sha256 has a line that isn't a SHA-256");
  const files = new Set(lines);
  if (files.size !== locked.files) return refuse(`it has ${files.size} files, and settings.json says ${locked.files}`);
  return { folders: locked.folders, files };
}

export function isInRepository(path: string): boolean {
  if (existsSync(join(path, ".git"))) return true;
  const parent = dirname(path);
  return parent !== path && isInRepository(parent);
}
