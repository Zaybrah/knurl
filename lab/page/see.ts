import { Detector } from "@knurl/detector-onnx";
import type * as Ort from "onnxruntime-web";
import { type Seen, seenFrom } from "../src/format";

/** As the camera page has it (MAX_TIPS in cameraModel.ts), so the same tips go into the counting. */
const MAX_TIPS = 10;

/**
 * What a model sees in a photo, with the detector of the camera page. The version of the detector is made from this file and
 * all that it uses (see build.mjs): keep out what doesn't change what a model sees, or every model has to look again.
 */
export async function modelAt(
  url: string,
): Promise<{ see: (photo: Blob) => Promise<Seen>; close: () => Promise<void> }> {
  const at = new URL("/ort/", location.href).href;
  const ort = (await import(`${at}ort.webgpu.bundle.min.mjs`)) as typeof Ort;
  ort.env.wasm.wasmPaths = at;
  // Photos have nothing to do with each other, so it doesn't follow the board from one to the next.
  const detector = await Detector.create({ model: url, ort, maxDarts: MAX_TIPS });
  return {
    see: async (photo) => {
      const image = await createImageBitmap(photo);
      const seen = seenFrom(await detector.detect(image));
      image.close();
      return seen;
    },
    close: () => detector.dispose(),
  };
}
