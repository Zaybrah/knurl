# 0002. License the code under AGPL-3.0

- Status: accepted
- Date: 2026-12-19

## Context

Knurl is a web platform that people will self-host and that we will also run as a public demo. With a permissive or plain GPL license, anyone could run a modified version as a closed hosted service without sharing their changes.

## Decision

All Knurl code is licensed under the GNU Affero General Public License v3.0 ([`LICENSE`](../../LICENSE)).

## Consequences

- Anyone who runs a modified Knurl as a network service must offer its source to its users.
- We can reuse code under AGPL-3.0, GPL-3.0 (for example OpenDartboard), and permissive licenses such as MIT and Apache-2.0.
- We cannot reuse code under non-commercial licenses (for example dart-sense and dmall00/OpenDarts) or code with no license at all (for example the DeepDarts code). See [the research](../research/autodarts-lens.md#4-open-source-landscape).
- The model and dataset have their own licenses ([0003](0003-model-apache-dataset-cc-by.md)).
