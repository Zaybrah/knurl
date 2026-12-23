# 0007. Keep our own training pictures private, and release the model under Apache-2.0

- Status: accepted
- Date: 2026-12-23
- Supersedes: [0003](0003-model-apache-dataset-cc-by.md)

## Context

[Decision 0003](0003-model-apache-dataset-cc-by.md) said that pictures and labels we collect ourselves would be published as a dataset under CC BY 4.0. We now want to collect pictures of real boards to train the detection model. They are made in people's homes, and someone can be in one by accident. The model needs the pictures; nobody else has to see them. No pictures have been collected under decision 0003.

## Decision

- **Model weights:** Apache-2.0, as before. We still do not use Ultralytics code or pretrained weights.
- **Pictures and labels we collect ourselves:** used for training and testing the detection model only. They are not published.
- **DeepDarts:** still part of the training data, credited under CC BY 4.0 with every model trained on it.

## Consequences

- Anyone may reuse the model, including in closed products. They cannot repeat its training exactly, because part of the data is not available.
- Every model card describes all training data, also what is not published: how many pictures and boards, how they were made, chosen and labelled, and what share of the training they were. It gives the results on DeepDarts and on our own pictures separately.
- We don't call the model "open source AI". We say that its weights are released under Apache-2.0.
- Collecting pictures needs explicit permission, cropping to the board on the device where the board is found, and a clear text about what is saved and what for. Publishing them later would need new permission and a new decision.
- Every training dependency, dataset and pretrained checkpoint must be checked for a compatible license before use, as before.
- Model 0.1.0 was trained on DeepDarts only, so nothing changes for it.
