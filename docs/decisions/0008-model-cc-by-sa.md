# 0008. Release the model under CC BY-SA 4.0 from version 0.4.0

- Status: accepted
- Date: 2026-12-27
- Changes: the model licence in [0007](0007-own-pictures-private.md). The rest of 0007 stays.

## Context

Models up to 0.3.0 learned from two real boards and many made-up ones. On other real boards they missed many darts. Training on photos of more real boards helps a lot, but we have hardly any of our own.

There are good photos with a free licence. Most of them, such as those of [DartScribe](https://huggingface.co/datasets/geforcefan/dartscribe), are under CC BY-SA 4.0: whoever shares something made from them has to use the same licence. It isn't settled whether a trained model counts as "made from" its training pictures.

## Decision

- **Model weights from 0.4.0 on:** CC BY-SA 4.0. We follow the wishes of the makers of the photos, also where the law may not ask for it.
- **Models up to 0.3.0** stay under Apache-2.0. They didn't learn from these photos.
- **The code** stays under AGPL-3.0 ([0002](0002-code-license-agpl.md)). The model is a separate file, and isn't in this repository.
- **Every release of such a model** names all makers and licences, and has a list of the photos with their SHA-256. The photos themselves aren't in it.

## Consequences

- Anyone may still use the model, also in a product they sell. They have to name the makers, and share a changed model under the same licence.
- A model that is trained further from 0.4.0 gets the same licence. For an Apache-2.0 model we would have to start from 0.3.0 again, without these photos.
- Photos with a licence that forbids commercial use or changes can't be used for training. Neither can photos without a clear licence and maker.
- As before, we don't use Ultralytics code or weights, or weights pretrained on ImageNet.
