import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gitVersion } from "./src/gitVersion";
const dir = process.argv[2]!;
const read = (p: string) => { try { return readFileSync(join(dir, ".git", p), "utf8"); } catch { return null; } };
console.log("HEAD:", read("HEAD")?.trim(), "| ref file:", read("refs/heads/feat/crash-net") ? "present" : "absent", "| packed-refs:", read("packed-refs") ? "present" : "absent");
console.log("gitVersion:", gitVersion(read));
