# 0007. Keep our own training pictures private, and release the model under Apache-2.0

- Status: accepted; the model licence is changed by [0008](0008-model-cc-by-sa.md) from version 0.4.0 on
- Date: 2026-12-23
- Supersedes: [0003](0003-model-apache-dataset-cc-by.md)

## Context

[Decision 0003](0003-model-apache-dataset-cc-by.md) said that pictures and labels we collect ourselves would be published as a dataset under CC BY 4.0. No pictures have been collected so far. We plan to collect pictures of real boards, with permission, to train the detection model. They would be made in people's homes, and someone could be in one by accident. The model needs the pictures; nobody else has to see them.

**Changed on 1 January 2027:** the owner chose that an AI service may look at pictures and camera logs, for example to mark where the darts are. People read that, with the names of the companies, before they say yes. What came in with a yes to an earlier text stays closed for it. The pictures still aren't published.

## Decision

- **Model weights:** Apache-2.0, as before. We still do not use Ultralytics code or pretrained weights.
- **Pictures and labels we will collect ourselves:** only for training and testing the detection model. They will not be published.
- **DeepDarts:** still part of the training data, credited under CC BY 4.0 with every model trained on it.

## Consequences

- Anyone may reuse the model, including in closed products. Once a model is trained on our own pictures too, others cannot repeat its training exactly, because part of the data is not available.
- Every model card describes all training data, also what is not published: how many pictures and boards, how they were made, chosen and labelled, and what share of the training they were. If our own pictures were used, it gives the results on DeepDarts and on those pictures separately.
- We don't call the model "open source AI". We say that its weights are released under Apache-2.0.
- Collecting pictures needs explicit permission, cropping to the board on the device where the board is found, and a clear text about what is saved and what for. Publishing them later would need new permission and a new decision.
- Every training dependency, dataset and pretrained checkpoint must be checked for a compatible license before use, as before.
- Model 0.1.0 was trained on DeepDarts only, so nothing changes for it. Models 0.2.0 and 0.3.0 were also trained on pictures of made-up boards, with nobody's home in them. They aren't published either, but the scripts that make them are.
