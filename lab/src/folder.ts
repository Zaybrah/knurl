import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { isInRepository, type Lock, sha256 } from "./lock";

export class LockedError extends Error {
  constructor() {
    super("These photos are locked: they still have to judge new models, so nobody may see what goes wrong in them.");
  }
}

/** A folder with pictures: outside every repository, and not locked. Nothing is written in it. */
export class PictureFolder {
  private readonly root: string;

  constructor(
    path: string,
    private readonly lock: Lock,
  ) {
    this.root = this.allowed(resolve(path));
    if (isInRepository(this.root))
      throw new Error(`${this.root} is in a Git repository. Pictures have to stay outside it.`);
  }

  /** The contents of a file in this folder. */
  read(file: string): Buffer {
    const path = this.allowed(resolve(this.root, file));
    const inside = relative(this.root, path);
    if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
      throw new Error(`${file} isn't in ${this.root}`);
    const data = readFileSync(path);
    if (this.lock.files.has(sha256(data))) throw new LockedError();
    return data;
  }

  json(file: string): unknown {
    return JSON.parse(this.read(file).toString("utf8"));
  }

  /** The real path, with every link followed: a link has another name than what it leads to. */
  private allowed(path: string): string {
    const isLocked = (p: string) => p.split(/[\\/]/).some((part) => this.lock.folders.includes(part.toLowerCase()));
    if (isLocked(path)) throw new LockedError();
    const real = realpathSync.native(path);
    if (isLocked(real)) throw new LockedError();
    return real;
  }
}
