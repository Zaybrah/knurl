import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { Seen } from "./format";
import { sha256 } from "./lock";
import { type Result, textOf, type Versions } from "./result";
import { segment } from "./sources/source";

const Place = z.object({ x: z.number(), y: z.number() });

export const SeenSchema: z.ZodType<Seen> = z.object({
  backend: z.enum(["webgpu", "wasm"]),
  boardFound: z.boolean(),
  calibration: z.array(Place).length(4),
  tips: z
    .array(
      z.object({
        ...{ x: z.number(), y: z.number(), boardX: z.number(), boardY: z.number() },
        ...{ segment, confidence: z.number(), isDart: z.boolean() },
      }),
    )
    .max(50),
});

/**
 * What the models saw, in the Lab's own folder: a file for each picture, model and version of the detector. So after a change
 * in the detector a model looks again. Nothing in it is ever replaced, so a figure can be worked out again later.
 */
export class Store {
  constructor(
    private readonly folder: string,
    readonly versions: Versions,
  ) {}

  /** What the model saw in these pictures so far, by their SHA-256. */
  seen(model: string, pictures: Iterable<string>): Map<string, Seen> {
    const all = new Map<string, Seen>();
    for (const picture of pictures) {
      const file = this.seenFile(model, picture);
      if (existsSync(file)) all.set(picture, SeenSchema.parse(JSON.parse(readFileSync(file, "utf8"))));
    }
    return all;
  }

  /** The first look stays. A later one only says whether the model sees the same again. */
  add(model: string, picture: string, seen: Seen): "new" | "same" | "different" {
    const file = this.seenFile(model, picture);
    const text = `${JSON.stringify(seen)}\n`;
    if (existsSync(file)) return readFileSync(file, "utf8") === text ? "same" : "different";
    write(file, text);
    return "new";
  }

  /**
   * Its name has the SHA-256 of what is in it: the same result is the same file. When another way of counting gives
   * another result, the old one stays beside it.
   */
  keep(result: Result): string {
    const text = textOf(result);
    const [photos, model, own] = [result.source.fingerprint, result.model, sha256(text)].map((h) => h.slice(0, 8));
    const name = result.source.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const file = join(this.folder, "results", `${name}-${photos}-${model}-${own}.json`);
    if (!existsSync(file)) write(file, text);
    return file;
  }

  private seenFile(model: string, picture: string): string {
    return join(this.folder, "seen", model, this.versions.detector, `${picture}.json`);
  }
}

/** Never half a file, also when the computer stops. */
function write(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.part`, text);
  renameSync(`${file}.part`, file);
}
