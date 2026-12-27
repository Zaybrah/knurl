# Detection spike

Phase 0 test of whether a phone camera can score steel-tip darts well enough. It holds:

- `detection/`: the training, evaluation and ONNX export code for the Knurl dart detector, written for this project (no code from DeepDarts or other unlicensed repositories).
- `web/`: a test page that opens the phone camera, scores darts in the browser with ONNX Runtime Web and logs every throw with a right/wrong tap.

The reusable browser module lives in [`packages/detector-onnx`](../packages/detector-onnx).

## The model

A keypoint detector in the "objects as points" style: a MobileNetV3-Large backbone (torchvision, BSD-3-Clause code) with a small feature pyramid and two heads at 1/4 resolution:

- a heatmap with five channels: the four calibration points (where the 5/20, 17/3, 8/11 and 13/6 wires meet the outer edge of the double ring) and dart tips;
- a sub-pixel x/y offset.

The four calibration points give a homography from the image to the board plane, so every dart tip gets board coordinates in millimetres and a segment (`T20`, `S5`, `DB`...). This is the approach of the DeepDarts paper (McNally et al., 2021), reimplemented with a heatmap head instead of a YOLO head.

The exported ONNX model includes the sigmoid and a 3x3 peak suppression, so a client only scans the output for maxima. Input: `image`, float32 RGB in [0, 1], shape `1x3x640x640`. Outputs: `peaks` `1x5x160x160`, `offsets` `1x2x160x160`. (Any input size divisible by 32 works; the released model uses 640.)

### Weights and licences

The model weights are released under CC BY-SA 4.0 from version 0.4.0 on (decision 0008), and under Apache-2.0 before that. Model files (`*.onnx`, `*.pt`) are not committed; they are published separately as GitHub Release assets.

- **Training data:** William McNally (2021), "DeepDarts Dataset", IEEE DataPort, DOI [10.21227/05e7-xs69](https://dx.doi.org/10.21227/05e7-xs69), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The method follows McNally et al., "DeepDarts: Modeling Keypoints as Objects for Automatic Scorekeeping in Darts using a Single Camera" (CVPR Workshops 2021).
- **No ImageNet initialisation in released weights.** torchvision's pretrained weights "may have their own licenses or terms and conditions derived from the dataset used for training", and ImageNet's terms allow only non-commercial research and education. Released models therefore start from random weights: either `pretrain.py` and then `--init_ssl` (model 0.1.0), or `--from_scratch`. ImageNet-initialised runs are fine for experiments, not for release.

## Training and evaluation

Data and runs live outside the repository, by default in `../knurl-work` next to the checkout:

```
knurl-work/
  data/labels.pkl                     # labels_pkl.zip from the dataset page (CC BY 4.0, free IEEE login)
  data/cropped_images/800/<folder>/   # cropped_images.zip from the dataset page
  runs/                               # checkpoints and logs
  models/                             # exported ONNX
  samples/                            # browser benchmark images (make_samples.py)
```

Both files come from the [DeepDarts dataset page](https://ieee-dataport.org/open-access/deepdarts-dataset) on IEEE DataPort (CC BY 4.0; a free IEEE account is needed to download). The author also links `cropped_images.zip` from that page as a public Google Drive file, which needs no account. The same `labels.pkl` is copied in the DeepDarts code repository, but that repository has no licence, so use the dataset page as the source.

```powershell
cd spike/detection
uv venv --python 3.12 ../../../knurl-work/.venv
uv pip install --python ../../../knurl-work/.venv/Scripts/python.exe torch torchvision --index-url https://download.pytorch.org/whl/cpu
uv pip install --python ../../../knurl-work/.venv/Scripts/python.exe pandas opencv-python-headless scipy onnx onnxruntime onnxscript
python test_board.py                       # scoring geometry checks
python check_labels.py                     # draws the board geometry over labelled images
# 1) 512 px from random weights (--from_scratch; see "Weights and licences"), 2) fine-tune at 640 px
# (without --from_scratch, training starts from torchvision's ImageNet weights: faster, but see below)
python train.py --out ../../../knurl-work/runs/run3 --from_scratch --epochs 40 --epoch_size 6000
python train.py --out ../../../knurl-work/runs/run2 --size 640 --init ../../../knurl-work/runs/run3/best.pt --lr 1e-3 --d2_repeat 6 --epochs 12 --epoch_size 6000
python evaluate.py --ckpt ../../../knurl-work/runs/run2/best.pt --split val --thresh 0.2 --sweep 0.2,0.3,0.4  # pick the threshold on val
python evaluate.py --ckpt ../../../knurl-work/runs/run2/best.pt --split test                                # then report test once
python export_onnx.py --ckpt ../../../knurl-work/runs/run2/best.pt --out ../../../knurl-work/models/knurl-darts.onnx
python failures.py --ckpt ../../../knurl-work/runs/run2/best.pt --out ../../../knurl-work/report/failures.png
python make_samples.py                     # test images + labels for the browser benchmark
```

**Self-supervised pretraining** replaces the ImageNet head start using only DeepDarts photos: `pretrain.py` hides random patches of the training photos and teaches the network to fill them in, without labels. It never sees validation or test photos. Fine-tune from it instead of `--from_scratch`:

```powershell
python pretrain.py --out ../../../knurl-work/runs/ssl1 --epochs 20 --epoch_size 6000
python train.py --out ../../../knurl-work/runs/run6 --init_ssl ../../../knurl-work/runs/ssl1/ssl.pt --epochs 40 --epoch_size 6000
python train.py --out ../../../knurl-work/runs/run7 --size 640 --init ../../../knurl-work/runs/run6/best.pt --lr 1e-3 --d2_repeat 6 --epochs 12 --epoch_size 6000
```

On the test photos this scored 94.9% of darts correctly (95% interval 94.3-95.6), against 94.0% (93.2-94.6) from random weights with the same training schedule.

On a PC without an NVIDIA GPU, an Intel integrated GPU trains about 2.5x faster than the CPU: install the XPU build of PyTorch (`--index-url https://download.pytorch.org/whl/xpu`) and pass `--device xpu --amp`. The first training step compiles GPU kernels and takes several minutes.

An integrated GPU uses system memory, so on Windows a 640 px run with 5 worker processes commits about 17 GB. This setup brings it down to about 5 GB with the same batch size and about the same speed:

```powershell
$env:OMP_NUM_THREADS = "1"; $env:MKL_NUM_THREADS = "1"
$env:PYTORCH_ALLOC_CONF = "expandable_segments:True"; $env:MIMALLOC_PURGE_DELAY = "0"
python train.py --device xpu --amp --thread_loader --workers 2 --threads 1 --grad_checkpoint --size 640 ...
```

If a run is killed, start it again with the same arguments plus `--resume <out>/last.pt`; it continues after the last finished epoch, or after the last `--save_every N` steps if you passed that.

The test split is the official DeepDarts split (folders listed in `dataset.py`): D1 has 2,000 face-on test images of one board, D2 has 150 images of a second board from varied angles. One model is trained on both training sets.

## The test page

```powershell
cd spike/web
pnpm install --ignore-workspace
node build.mjs
node serve.mjs --model ../../../knurl-work/models/knurl-darts.onnx
```

The server prints the addresses to open. The camera only works in a secure context, so the page is served over HTTPS with a self-signed certificate (created once in `spike/web/.cert/`).

On a phone on the same Wi-Fi:

1. Open the `https://<PC address>:8443/` URL the server prints.
2. Accept the certificate warning (Safari: "Show Details" → "visit this website"; Chrome: "Advanced" → "Proceed").
3. Press **Start camera** and allow camera access. Frame the whole board; the overlay draws the detected rings in yellow when the board is found.
4. Throw. With **Auto trigger** on, the page waits for movement to stop, scores the frame and lists the new darts. Tap ✓ or ✗ for each dart; after ✗ type the correct segment. Use **Dart not detected** for a dart the page missed.
5. **Export CSV** or **Export JSON** downloads the log (also kept in the browser's local storage).

URL options: `?ep=wasm` forces the WASM backend, `?image=/samples/<file>` scores one image, `?bench=200` runs the sample benchmark.

Headless checks (Playwright's Chromium):

```powershell
node headless-test.mjs bench --n 200                  # WebGPU
node headless-test.mjs bench --n 200 --ep wasm --throttle 6   # WASM, CPU slowed 6x (mid-range phone proxy)
node headless-test.mjs camera --video ../../../knurl-work/samples/fake_camera.mjpeg --seconds 10
```
