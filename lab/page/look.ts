import { Detector } from "@knurl/detector-onnx";
import type * as Ort from "onnxruntime-web";
import { seenFrom } from "../src/format";

/** As the camera page has it (MAX_TIPS in cameraModel.ts), so the same tips go into the counting. */
const MAX_TIPS = 10;

export interface Looked {
  seen: number;
  /** Photos in which the model saw something else than the first time. */
  different: number;
}

/**
 * Lets a model look at pictures, one at a time, with the detector of the camera page. Each is saved at once, so it can stop
 * and go on later. `then` is called after each, and stops it by giving false.
 */
export async function look(model: string, pictures: string[], then: (done: Looked) => boolean): Promise<Looked> {
  const at = new URL("/ort/", location.href).href;
  const ort = (await import(`${at}ort.webgpu.bundle.min.mjs`)) as typeof Ort;
  ort.env.wasm.wasmPaths = at;
  // Photos have nothing to do with each other, so it doesn't follow the board from one to the next.
  const detector = await Detector.create({ model: `/model/${model}`, ort, maxDarts: MAX_TIPS });
  const done: Looked = { seen: 0, different: 0 };
  try {
    for (const picture of pictures) {
      const image = await createImageBitmap(await (await ok(fetch(`/picture/${picture}`))).blob());
      const seen = seenFrom(await detector.detect(image));
      image.close();
      const query = new URLSearchParams({ model, picture });
      const saved = await ok(fetch(`/api/seen?${query}`, { method: "PUT", body: JSON.stringify(seen) }));
      done.seen++;
      if (((await saved.json()) as { was: string }).was === "different") done.different++;
      if (!then(done)) break;
    }
  } finally {
    await detector.dispose();
  }
  return done;
}

export async function ok(answer: Promise<Response>): Promise<Response> {
  const res = await answer;
  if (!res.ok) throw new Error(await res.text());
  return res;
}
