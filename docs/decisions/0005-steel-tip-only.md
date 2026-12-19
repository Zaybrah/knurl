# 0005. Support steel-tip darts only

- Status: accepted
- Date: 2026-12-19

## Context

Soft-tip electronic boards (for example GRANBOARD) already score darts with sensors and come with their own apps. Camera scoring matters for traditional bristle boards with steel-tip darts, which is also the market Autodarts, Scolia and the phone apps serve.

## Decision

Knurl targets standard steel-tip darts on bristle dartboards. Soft-tip and electronic boards are out of scope.

## Consequences

- The detection model, datasets and board geometry assume a standard steel-tip board layout.
- Soft-tip support could be reconsidered later, for example through the open event protocol, without changing the core.
