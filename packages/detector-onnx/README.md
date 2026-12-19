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
| `boardFound`             | All four calibration points found with enough confidence.                                                                                                                                                                                               |
| `darts[]`                | Dart tips, most confident first (at most 3 by default): `segment` (`S1`-`S20`, `D1`-`D20`, `T1`-`T20`, `SB` = 25, `DB` = 50, `MISS`), `score`, `confidence` (0-1), `boardX`/`boardY` (mm, bull at the origin, x right, y down), `x`/`y` (frame pixels). |
| `calibration[]`          | The four calibration points in frame pixels: top (5/20 wire), bottom (17/3), left (8/11), right (13/6), each with a confidence.                                                                                                                         |
| `crop`                   | The square of the frame the model looked at.                                                                                                                                                                                                            |
| `inferenceMs`, `totalMs` | Model time and total time for this call.                                                                                                                                                                                                                |

`detect()` is stateless by default: it looks at the centred square of the frame and, when the board it finds is off-centre or at a different scale than the model expects, runs a second pass on a square fitted to the board. Pass `trackBoard: true` to `Detector.create` to start from the previous frame's board square instead (one pass per frame for a fixed camera). Pass `{ crop }` to `detect` to choose the square yourself.

Segments and board geometry come from `@knurl/rules` (`segmentAt`, `BOARD`, `parseSegment`, `segmentValue`, re-exported here). This package adds the calibration point positions (`CALIBRATION_MM`) and the image-to-board `homography`, which overlays can use to draw the rings.

## Model

`image`: float32 RGB in [0, 1], `1x3x512x512`. Outputs: `peaks` (`1x5x128x128`, sigmoid heatmaps after 3x3 peak suppression; channels 0-3 calibration points, 4 dart tips) and `offsets` (`1x2x128x128`, sub-cell x/y). Training code and benchmark: [`spike/detection`](../../spike/detection). Weights: Apache-2.0; training data: DeepDarts dataset, CC BY 4.0.

## Development

```powershell
pnpm install --ignore-workspace
pnpm run typecheck
pnpm test
```
