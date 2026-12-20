"""Export a checkpoint to ONNX (with sigmoid + peak suppression baked in) and check it."""
import argparse

import numpy as np
import onnxruntime as ort
import torch

from model import DartNet, DartNetExport


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--fp16", action="store_true", help="also write a float16-weights copy")
    args = ap.parse_args()
    ck = torch.load(args.ckpt, map_location="cpu")
    size = ck.get("size", 512)
    net = DartNet(pretrained=False)
    net.load_state_dict(ck["model"])
    exp = DartNetExport(net).eval()
    x = torch.rand(1, 3, size, size)
    torch.onnx.export(exp, x, args.out, input_names=["image"], output_names=["peaks", "offsets"],
                      opset_version=17, dynamo=False)
    with torch.no_grad():
        ref = [t.numpy() for t in exp(x)]
    sess = ort.InferenceSession(args.out, providers=["CPUExecutionProvider"])
    got = sess.run(None, {"image": x.numpy()})
    for r, g in zip(ref, got):
        print("max abs diff", float(np.abs(r - g).max()))
    if args.fp16:
        import onnx
        from onnxruntime.transformers.float16 import convert_float_to_float16

        m = convert_float_to_float16(onnx.load(args.out), keep_io_types=True)
        onnx.save(m, args.out.replace(".onnx", ".fp16.onnx"))
        print("wrote fp16 copy")


if __name__ == "__main__":
    main()
