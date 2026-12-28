import { z } from "zod";
import { PictureFolder } from "../folder";
import type { Source } from "../format";
import { type Lock, sha256 } from "../lock";
import { segment, sourceOf } from "./source";

const Dart = z.object({
  segment,
  x: z.number(),
  y: z.number(),
  or: z.array(segment).default([]),
  why: z.string().default(""),
});
/**
 * "tip hidden", also after something else, or a note that begins with "hidden behind". Not "flight hidden, tip clear": of a
 * dart with its tip in sight a model can be asked to see it.
 */
const TIP_HIDDEN = /\btip (is )?hidden\b|^hidden behind\b/i;

const Labels = z.object({ photos: z.record(z.string(), z.array(Dart).max(3)) });

/**
 * Photos of which a person marked the darts by eye: `labels.json` with the tips in pixels, and `photos/<id>.jpeg`. Nobody
 * marked the board in them. `why` says in words what made a dart hard to mark.
 */
export function markedPhotos(path: string, name: string, lock: Lock): Source {
  const folder = new PictureFolder(path, lock);
  const { photos } = Labels.parse(folder.json("labels.json"));
  const turns = Object.entries(photos).map(([id, darts]) => {
    const file = `photos/${id}.jpeg`;
    return {
      id,
      pictures: [{ file, sha256: sha256(folder.read(file)), board: null, shows: darts.length }],
      thrown: darts.map(({ segment, or, x, y, why }) => ({
        ...{ segment, or },
        place: { px: { x, y } },
        hidden: TIP_HIDDEN.test(why),
      })),
    };
  });
  return sourceOf(name, false, turns);
}
