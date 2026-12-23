# 0003. Release the model under Apache-2.0 and the dataset under CC BY 4.0

- Status: superseded by [0007](0007-own-pictures-private.md)
- Date: 2026-12-19

## Context

The most popular training framework, Ultralytics YOLO, is AGPL-3.0, and Ultralytics treats models trained with it as AGPL too. That would stop other apps, including closed ones and board makers, from reusing our model. One goal of Knurl is to become the open base that others build on, and the largest open dataset, DeepDarts, is CC BY 4.0.

## Decision

- **Model weights:** Apache-2.0. We train with an Apache-2.0 (or similarly permissive) detector such as YOLOX or RT-DETR, and **do not use Ultralytics** code or pretrained weights.
- **Dataset:** CC BY 4.0. This includes images and labels we collect, such as opt-in corrections from players. The DeepDarts dataset (CC BY 4.0) may be used with attribution.

## Consequences

- Anyone may reuse the model and data, including in closed products, with attribution.
- Every training dependency and pretrained checkpoint must be checked for a compatible license before use.
- Data from players needs explicit opt-in, cropping to the board on the device, and a clear data policy, because it becomes public.
