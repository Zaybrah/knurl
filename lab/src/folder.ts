import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { isInRepository, type Lock, sha256 } from "./lock";

export class LockedError extends Error {
  constructor() {
    super("These photos are locked: they still have to judge new models, so nobody may see what goes wrong in them.");
  }
}

/** The real path, with every link followed: a link has another name than what it leads to. */
function unlocked(path: string, lock: Lock): string {
  const isLocked = (p: string) => p.split(/[\\/]/).some((part) => lock.folders.includes(part.toLowerCase()));
  if (isLocked(path)) throw new LockedError();
  const real = realpathSync.native(path);
  if (isLocked(real)) throw new LockedError();
  return real;
}

/** Any file that the Lab gives out goes through this, also one that is said to be a model. */
export function readUnlocked(path: string, lock: Lock): Buffer {
  const data = readFileSync(unlocked(path, lock));
  if (lock.files.has(sha256(data))) throw new LockedError();
  return data;
}

/** A folder with pictures: outside every repository, and not locked. Nothing is written in it. */
export class PictureFolder {
  private readonly root: string;

  constructor(
    path: string,
    private readonly lock: Lock,
  ) {
    this.root = unlocked(resolve(path), lock);
    if (isInRepository(this.root))
      throw new Error(`${this.root} is in a Git repository. Pictures have to stay outside it.`);
  }

  /** The contents of a file in this folder. */
  read(file: string): Buffer {
    const path = unlocked(resolve(this.root, file), this.lock);
    const inside = relative(this.root, path);
    if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
      throw new Error(`${file} isn't in ${this.root}`);
    return readUnlocked(path, this.lock);
  }

  json(file: string): unknown {
    return JSON.parse(this.read(file).toString("utf8"));
  }
}
