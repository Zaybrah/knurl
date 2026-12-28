import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { LockedError, PictureFolder, readUnlocked } from "./folder";
import type { Source } from "./format";
import { type Lock, readLock, sha256 } from "./lock";
import { deepDarts } from "./sources/deepdarts";
import { markedPhotos } from "./sources/marked-photos";

const Text = z.string().min(1);
const About = {
  name: Text,
  folder: Text,
  /** What people have to know about these photos. */
  note: Text.optional(),
  /** By the name of a model: what it should give, so a change in the code that moves the figures is noticed. */
  known: z.record(Text, z.object({ darts: z.int(), extra: z.int(), turns: z.int() })).optional(),
};
const Settings = z.object({
  sets: z
    .array(
      z.discriminatedUnion("type", [
        z.object({ type: z.literal("marked"), ...About }),
        z.object({ type: z.literal("deepdarts"), ...About, set: z.enum(["d1", "d2"]) }),
      ]),
    )
    .default([]),
  models: z.array(z.object({ name: Text, file: Text })).default([]),
});

export type Known = Record<string, { darts: number; extra: number; turns: number }>;

/** `refused`: why it can't be opened, for example because it is locked. */
export type OpenSet =
  | { name: string; type: "marked" | "deepdarts"; source: Source; note?: string | undefined; known?: Known | undefined }
  | { name: string; refused: string; isLocked: boolean };

export interface Lab {
  /** Its own folder, outside every repository: the settings, and what the models saw. */
  folder: string;
  sets: OpenSet[];
  /** By the SHA-256 of the file. */
  models: Map<string, { name: string; file: string }>;
  /** Every picture of the sets that are open, by its SHA-256. Nothing else can be asked for. */
  pictures: Map<string, { folder: PictureFolder; file: string }>;
}

/** Opens what `settings.json` in the Lab's own folder names. See README.md. */
export function openLab(labFolder: string | undefined = process.env.KNURL_LAB): Lab {
  const lock = readLock(labFolder);
  const folder = realpathSync.native(labFolder!);
  const { sets, models } = Settings.parse(
    JSON.parse(readFileSync(join(folder, "settings.json"), "utf8").replace(/^\uFEFF/, "")),
  );
  const names = [...sets, ...models].map((s) => s.name);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice !== undefined) throw new Error(`settings.json has two of the name ${twice}`);
  const pictures: Lab["pictures"] = new Map();
  return {
    folder,
    sets: sets.map((s): OpenSet => {
      try {
        const source =
          s.type === "marked" ? markedPhotos(s.folder, s.name, lock) : deepDarts(s.folder, s.name, s.set, lock);
        remember(pictures, source, new PictureFolder(s.folder, lock));
        return { name: s.name, type: s.type, source, note: s.note, known: s.known };
      } catch (e) {
        return { name: s.name, refused: (e as Error).message, isLocked: e instanceof LockedError };
      }
    }),
    models: new Map(models.map(({ name, file }) => [sha256(modelFile(name, file, lock)), { name, file }])),
    pictures,
  };
}

function remember(pictures: Lab["pictures"], source: Source, folder: PictureFolder): void {
  for (const { file, sha256 } of source.turns.flatMap((t) => t.pictures)) pictures.set(sha256, { folder, file });
}

function modelFile(name: string, file: string, lock: Lock): Buffer {
  if (!existsSync(file)) throw new Error(`The file of model ${name} isn't there: ${file}`);
  return readUnlocked(resolve(file), lock);
}
