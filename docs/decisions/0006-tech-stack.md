# 0006. Tech stack: TypeScript monorepo with React, Node, WebSockets and SQLite

- Status: accepted
- Date: 2026-12-19

## Context

Knurl runs on three kinds of screens (camera phone, remote phone, scoreboard on a TV or laptop) plus a self-hostable server. The game rules must work the same in the browser and on the server, so local play keeps working when the network drops, and contributors should need to learn as little as possible. The detection model from the spike runs in the browser with ONNX Runtime Web and ships as a TypeScript module.

## Decision

- **TypeScript everywhere**, in one **pnpm workspaces** monorepo:
  - `packages/rules`: the pure game engine (X01, Cricket, board geometry, stats). No I/O, shared by browser and server.
  - `packages/protocol`: the open event protocol v0 as zod schemas, plus the `Detector` plug-in interface. Documented in `docs/protocol.md`.
  - `apps/server`: Node server with **Fastify** and `@fastify/websocket` for rooms and the realtime hub, REST for stats.
  - `apps/web`: **React + Vite** installable web app (PWA) for every role.
- **SQLite** through Node's built-in `node:sqlite` module, so the server has no native dependencies to compile and the Docker image stays small. Node 24 or newer is required.
- **Vitest** for unit tests, **Playwright** for end-to-end tests, ESLint (typescript-eslint) and Prettier for style.
- **TypeScript 6.0**, not 7: typescript-eslint does not support the native TypeScript 7 compiler yet.
- Internal packages are consumed as TypeScript source (no separate build step). The server is bundled with esbuild for production; the web app is built by Vite.
- **One `pnpm check` command** runs lint, format check, typecheck, unit tests and build. It is run locally before every pull request and its result goes in the pull request description. Hosted CI (GitHub Actions) is deferred for now.
- **Docker** for self-hosting: one self-contained container configured by environment variables, with SQLite on a volume and a health endpoint, plus a `docker-compose.yml`.

## Consequences

- One language and one toolchain for phone, TV and server; the rules engine is tested once and used everywhere.
- Fastify is a mature, fast and lean choice with first-party WebSocket and static-file plugins. Hono would also work; Fastify was picked for its plugins.
- `node:sqlite` ties the server to Node 24+. That is the current LTS line, so this is acceptable.
- Without hosted CI, a broken pull request can only be caught by running `pnpm check` locally. Adding a GitHub Actions workflow later is a small change.
