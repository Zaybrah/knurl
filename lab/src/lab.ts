import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { PictureFolder } from "./folder";
import type { Source } from "./format";
import { readLock, sha256 } from "./lock";
import { deepDarts } from "./sources/deepdarts";
import { markedPhotos } from "./sources/marked-photos";

const Text = z.string().min(1);
const Settings = z.object({
  sets: z
    .array(
      z.discriminatedUnion("type", [
        z.object({ type: z.literal("marked"), name: Text, folder: Text }),
        z.object({ type: z.literal("deepdarts"), name: Text, folder: Text, set: z.enum(["d1", "d2"]) }),
      ]),
    )
    .default([]),
  models: z.array(z.object({ name: Text, file: Text })).default([]),
});

/** `refused`: why it can't be opened, for example because it is locked. */
export type OpenSet = { name: string; source: Source } | { name: string; refused: string };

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
        const source = s.type === "marked" ? markedPhotos(s.folder, s.name, lock) : deepDarts(s.folder, s.set, lock);
        remember(pictures, source, new PictureFolder(s.folder, lock));
        return { name: s.name, source: { ...source, name: s.name } };
      } catch (e) {
        return { name: s.name, refused: (e as Error).message };
      }
    }),
    models: new Map(models.map(({ name, file }) => [sha256(modelFile(name, file)), { name, file }])),
    pictures,
  };
}

function remember(pictures: Lab["pictures"], source: Source, folder: PictureFolder): void {
  for (const { file, sha256 } of source.turns.flatMap((t) => t.pictures)) pictures.set(sha256, { folder, file });
}

function modelFile(name: string, file: string): Buffer {
  if (!existsSync(file)) throw new Error(`The file of model ${name} isn't there: ${file}`);
  return readFileSync(file);
}
