"""Keypoint detector: MobileNetV3 backbone + light FPN + CenterNet-style heads.

Input: float RGB in [0, 1], NCHW. Outputs at stride 4: per-class keypoint heatmap
logits (4 calibration points + dart tip) and sub-cell x/y offsets.
"""
import torch
import torch.nn as nn
import torch.nn.functional as F
from torchvision.models import MobileNet_V3_Large_Weights, mobilenet_v3_large

TAPS = (3, 6, 12, 16)  # feature indices at strides 4, 8, 16, 32
TAP_CH = (24, 40, 112, 960)


def sep_conv(c_in, c_out):
    return nn.Sequential(
        nn.Conv2d(c_in, c_in, 3, padding=1, groups=c_in, bias=False),
        nn.BatchNorm2d(c_in),
        nn.ReLU(inplace=True),
        nn.Conv2d(c_in, c_out, 1, bias=False),
        nn.BatchNorm2d(c_out),
        nn.ReLU(inplace=True),
    )


class DartNet(nn.Module):
    def __init__(self, num_classes=5, width=96, pretrained=True):
        super().__init__()
        weights = MobileNet_V3_Large_Weights.IMAGENET1K_V2 if pretrained else None
        self.backbone = mobilenet_v3_large(weights=weights).features[: TAPS[-1] + 1]
        self.lateral = nn.ModuleList(nn.Conv2d(c, width, 1) for c in TAP_CH)
        self.smooth = nn.ModuleList(sep_conv(width, width) for _ in TAP_CH[:-1])
        self.head = sep_conv(width, width)
        self.heat = nn.Conv2d(width, num_classes, 1)
        self.off = nn.Conv2d(width, 2, 1)
        nn.init.constant_(self.heat.bias, -4.6)  # prior p=0.01
        self.register_buffer("mean", torch.tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1))
        self.register_buffer("std", torch.tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1))

    def forward(self, x):
        x = (x - self.mean) / self.std
        feats = []
        for i, layer in enumerate(self.backbone):
            x = layer(x)
            if i in TAPS:
                feats.append(x)
        y = self.lateral[-1](feats[-1])
        for i in range(len(feats) - 2, -1, -1):
            y = F.interpolate(y, size=feats[i].shape[-2:], mode="nearest") + self.lateral[i](feats[i])
            y = self.smooth[i](y)
        y = self.head(y)
        return self.heat(y), self.off(y)


class DartNetExport(nn.Module):
    """Inference wrapper: sigmoid + 3x3 peak suppression, so clients only scan for maxima."""

    def __init__(self, net):
        super().__init__()
        self.net = net

    def forward(self, x):
        heat, off = self.net(x)
        heat = torch.sigmoid(heat)
        peaks = heat * (F.max_pool2d(heat, 3, stride=1, padding=1) == heat).float()
        return peaks, torch.sigmoid(off)


def focal_loss(logits, gt):
    p = torch.sigmoid(logits).clamp(1e-4, 1 - 1e-4)
    pos = gt.eq(1).float()
    neg = 1 - pos
    pos_loss = torch.log(p) * (1 - p) ** 2 * pos
    neg_loss = torch.log(1 - p) * p**2 * (1 - gt) ** 4 * neg
    n = pos.sum()
    return -(pos_loss.sum() + neg_loss.sum()) / n.clamp(min=1)


def offset_loss(off_logits, ind, target, mask):
    b, c, h, w = off_logits.shape
    off = torch.sigmoid(off_logits).view(b, c, h * w).permute(0, 2, 1)
    pred = off.gather(1, ind.unsqueeze(-1).expand(-1, -1, 2))
    m = mask.unsqueeze(-1)
    return (F.l1_loss(pred * m, target * m, reduction="sum")) / (m.sum() * 2).clamp(min=1)
