import { z } from "zod";
import { PictureFolder } from "../folder";
import type { Source } from "../format";
import { type Lock, sha256 } from "../lock";
import { segment, sourceOf } from "./source";

const Place = z.tuple([z.number(), z.number()]).transform(([x, y]) => ({ x, y }));
const Labels = z.array(
  z
    .object({
      file: z.string(),
      set: z.enum(["d1", "d2"]),
      darts: z.array(segment).max(3),
      points: z.array(Place),
      board: z.array(Place).length(4),
    })
    .refine((l) => l.points.length === l.darts.length, "each dart needs a point"),
);

/**
 * The test photos of DeepDarts, as `spike/detection/make_samples.py` exports them. The two sets have another board and
 * camera, so they are two sources. The models learned from other photos of both boards.
 */
export function deepDarts(path: string, set: "d1" | "d2", lock: Lock): Source {
  const folder = new PictureFolder(path, lock);
  const turns = Labels.parse(folder.json("labels.json"))
    .filter((l) => l.set === set)
    .map(({ file, darts, points, board }) => ({
      id: file,
      pictures: [{ file, sha256: sha256(folder.read(file)), board, shows: darts.length }],
      thrown: darts.map((segment, i) => ({ segment, or: [], place: { px: points[i]! }, hidden: false })),
    }));
  return sourceOf(`deepdarts-${set}`, true, turns);
}
