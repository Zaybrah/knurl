# @knurl/detector-onnx

Finds the dartboard and dart tips in a camera frame with the Knurl detection model and ONNX Runtime Web (WebGPU, with a WASM fallback), and scores each dart.

```ts
import * as ort from "onnxruntime-web/webgpu";
import { Detector } from "@knurl/detector-onnx";

ort.env.wasm.wasmPaths = "/ort/"; // where the onnxruntime-web .wasm/.mjs files are served
const detector = await Detector.create({ model: "/models/knurl-darts.onnx", ort });

const r = await detector.detect(videoElement);
if (r.boardFound) for (const d of r.darts) console.log(d.segment, d.confidence, d.boardX, d.boardY);
```

`detect(frame)` accepts a video, image, canvas or `ImageBitmap` and returns:

| Field                    | Meaning                                                                                                                                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `boardFound`             | All four calibration points found with enough confidence, where a board can have them: not mirrored or crossed, and at most 70 degrees from straight in front.                                                                                          |
| `darts[]`                | Dart tips, most confident first (at most 3 by default): `segment` (`S1`-`S20`, `D1`-`D20`, `T1`-`T20`, `SB` = 25, `DB` = 50, `MISS`), `score`, `confidence` (0-1), `boardX`/`boardY` (mm, bull at the origin, x right, y down), `x`/`y` (frame pixels). |
| `calibration[]`          | The four calibration points in frame pixels: top (5/20 wire), bottom (17/3), left (8/11), right (13/6), each with a confidence.                                                                                                                         |
| `crop`                   | The square of the frame the model looked at.                                                                                                                                                                                                            |
| `frame`                  | The size of the frame: `width` and `height`.                                                                                                                                                                                                            |
| `inferenceMs`, `totalMs` | Model time and total time for this call.                                                                                                                                                                                                                |

`detect()` is stateless by default. It looks at the centred square of the frame. When it finds no board there, it looks again at the middle, enlarged 1.5 and then 2 times: a board that is small in the picture, or seen from the side, is too small for the model otherwise. When the board it finds is off-centre or at a different scale than the model expects, it runs one more pass on a square fitted to the board, and only that result counts: a board that isn't there from closer up was a mistake.

Pass `trackBoard: true` to `Detector.create` to start from the previous frame's board square instead: one pass per frame for a fixed camera. While it has no board, it takes one extra look per frame, 1.5 and 2 times in turn. Pass `{ crop }` to `detect` to choose the square yourself.

Every look in one call is at the same picture, also of a playing video, and the page gets a turn between two looks. Calls wait for each other, so the model doesn't run twice at once. Pass `{ stopped: () => boolean }` to give up early: once it says `true`, the call rejects instead of giving a result. The next one still waits until it is done, because two runs at once damage the memory of ONNX Runtime on a graphics card. `runOf()` makes the runs of a second model wait in the same line. A call rejects with `ModelFailed` when the model itself failed. After that nothing runs in that ONNX Runtime any more, because on a graphics card the next run freezes the page. Then, or when a call never ends, load ONNX Runtime once more (another address gives another one) and go on in it with `restart({ model, ort })`: it still knows where the board is. `release()` lets go of the last picture, for when the camera stops.

Pass `{ there }` to `detect` to have another computer look: a function that gets the picture and a square of it, and answers with the points that a model finds there, or with `null`. After a `null` this detector looks by itself, at the same picture. Everything else stays here: which board it is, where that was, and what the points are on the board. `find(picture, square)` is the other end: it gives those points, and remembers nothing.

`boardView(calibration, width, height)` says how the camera sees a board, from its four calibration points, or `null` when they can't be one. `oval` is the short side of the board's oval divided by its long side: 1 straight in front, 0.87 at 30, 0.71 at 45, 0.5 at 60 degrees. `fill` is the longest side of the double ring as part of the short side of the picture.

Segments and board geometry come from `@knurl/rules` (`segmentAt`, `BOARD`, `parseSegment`, `segmentValue`, re-exported here). This package adds the calibration point positions (`CALIBRATION_MM`) and the image-to-board `homography`, which overlays can use to draw the rings.

`checkTwenty(result, run)` says whether a second model takes the same number for the 20 as the first one did. `run` runs that model on one input: `runOf(ort, session)` makes it from a session. The rules are in [`second-opinion.ts`](src/second-opinion.ts).

## Model

`image`: float32 RGB in [0, 1], `1x3x640x640` (the model file's size; pass `inputSize` to `Detector.create` for a model exported at another size). Outputs: `peaks` (`1x5x160x160`, sigmoid heatmaps after 3x3 peak suppression; channels 0-3 calibration points, 4 dart tips) and `offsets` (`1x2x160x160`, sub-cell x/y). Training code and benchmark: [`spike/detection`](../../spike/detection). Weights: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) from 0.4.0 on, Apache-2.0 before. If you pass the model on, name its makers: see its [credits](../../docs/model-credits.md). Training data: William McNally (2021), "DeepDarts Dataset", IEEE DataPort, DOI [10.21227/05e7-xs69](https://dx.doi.org/10.21227/05e7-xs69), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), [pictures of made-up boards](../../spike/detection/made_up) by the Knurl project, and photos of real boards from [DartScribe](https://huggingface.co/datasets/geforcefan/dartscribe) by Ercan Akyürek (CC BY-SA 4.0) and [others](../../docs/model-credits.md).

## Check of the 20

A second model with the same input and outputs, [check of the 20 0.1.0](https://github.com/Zaybrah/knurl/releases/tag/check-20-v0.1.0), only says which number is the 20. **It doesn't count darts:** as a dart counter it failed its tests. On ten real boards that weren't used to make it, turned by a computer, it let no wrong 20 through in 2,984 looks, where the first model by itself let 131 through. It hasn't been tried with a phone on a stand. It has the same licence and [credits](../../docs/model-credits.md).

## Getting the model files

The models are not in git. Each version is published as a GitHub Release asset (tag `model-v<version>` or `check-20-v<version>`) with a model card and a SHA-256. [`model.json`](model.json) and [`check-20.json`](check-20.json) name the current versions, their download URLs and their hashes.

The current model, 0.5.0, is **experimental**. On photos of 14 real boards that it wasn't trained on, with made-up darts, it gets 702 of 970 darts right (72%), where 0.4.0 gets 654 (67%), and it sees 68 that aren't there (127). On 27 photos of one other real board with real darts it gets 61 of 74 right (0.4.0: 60), sees 4 darts that aren't there (7), and makes a mistake in 13 of the 26 turns (12). On pictures that a phone saved in two games at that board it gets 263 of 282 right (257) and sees 20 that aren't there (34). The few more right ones on that board can be chance. Darts close together are often missed. It can also see darts on an empty board, most of all on a worn one. On the DeepDarts test photos it scores 95.8% of darts correctly; those photos are of boards it was trained on. So offer scoring by hand first, and manual correction alongside the model. See the model card in the [`model-v0.5.0` release](https://github.com/Zaybrah/knurl/releases/tag/model-v0.5.0).

```powershell
pnpm --filter @knurl/detector-onnx fetch-model --out apps/web/public/models
# or, offline / self-hosted, from files you already have:
node packages/detector-onnx/scripts/fetch-model.mjs --out apps/web/public/models --from knurl-darts-0.5.0.onnx --from knurl-check-20-0.1.0.onnx
```

The script writes both with their versioned names, skips the download when a file with the right hash is already there, and exits non-zero on a hash mismatch so a build fails instead of serving a wrong model.

To serve it from a web app:

- Serve the model as a static file, for example `/models/knurl-darts-0.5.0.onnx`. The name is versioned, so it can be cached as immutable. Build the URL from the manifest: `import manifest from "@knurl/detector-onnx/model.json"` → `` `/models/${manifest.file}` ``.
- Serve onnxruntime-web's `ort-wasm-simd-threaded*.wasm` and `*.mjs` files (from `node_modules/onnxruntime-web/dist/`) and point `ort.env.wasm.wasmPaths` at them. Serve `.wasm` as `application/wasm`.
- The camera needs HTTPS.
- Optional but worth it: send `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on the camera page. With them the WASM fallback can use several threads, which is several times faster on phones without WebGPU. They also block cross-origin resources without CORP/CORS headers on that page.

## Development

```powershell
pnpm install --ignore-workspace
pnpm run typecheck
pnpm test
```
