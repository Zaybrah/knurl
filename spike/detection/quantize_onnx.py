"""Quantize the exported model to int8 (QDQ, per-channel) with calibration images from the val split.

int8 runs roughly twice as fast on the WASM backend (phones without WebGPU). Check the
accuracy with `evaluate.py --onnx <file>` before using it.
"""
import argparse

import numpy as np
import onnx
from onnxruntime.quantization import CalibrationDataReader, QuantFormat, QuantType, quantize_static
from onnxruntime.quantization.shape_inference import quant_pre_process

from dataset import DartsDataset, load_split


class Reader(CalibrationDataReader):
    def __init__(self, labels, images, size, n):
        d1 = DartsDataset(load_split(labels, "d1", "val"), images, size)
        d2 = DartsDataset(load_split(labels, "d2", "val"), images, size)
        rng = np.random.default_rng(0)
        self.items = [(d1, int(i)) for i in rng.choice(len(d1), n * 3 // 4, replace=False)] + \
                     [(d2, int(i)) for i in rng.choice(len(d2), n // 4, replace=False)]
        self.pos = 0

    def get_next(self):
        if self.pos >= len(self.items):
            return None
        ds, i = self.items[self.pos]
        self.pos += 1
        return {"image": ds[i][0].unsqueeze(0).numpy()}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--labels", default="../../../knurl-work/data/labels.pkl")
    ap.add_argument("--images", default="../../../knurl-work/data/cropped_images/800")
    ap.add_argument("--size", type=int, default=512)
    ap.add_argument("--n", type=int, default=200)
    ap.add_argument("--backbone_only", action="store_true",
                    help="keep the feature pyramid and heads in float (keypoint precision)")
    args = ap.parse_args()
    pre = args.out.replace(".onnx", ".pre.onnx")
    quant_pre_process(args.model, pre)
    exclude = []
    if args.backbone_only:
        exclude = [n.name for n in onnx.load(pre).graph.node if n.name and not n.name.startswith("/net/backbone.")]
    quantize_static(pre, args.out, Reader(args.labels, args.images, args.size, args.n),
                    quant_format=QuantFormat.QDQ, per_channel=True, nodes_to_exclude=exclude,
                    activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8)
    print("wrote", args.out)


if __name__ == "__main__":
    main()
