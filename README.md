# Knurl

An open-source, self-hostable darts website with your phone as the companion.

## Vision

Knurl aims to make automatic dart scoring available to anyone with a steel-tip dartboard and a phone. The phone you already own watches the board and scores your throws, or acts as a remote and scoreboard, while the website runs the games, tracks your stats and lets you play others. Everything is open: the code, the detection model, the training data and the game protocol, so you can run it on your own hardware and the community can improve it together. Knurl is the grip pattern machined into a tungsten dart barrel, hence the name.

## Status

Work in progress towards the first playable version: the rules engine, the [event protocol](docs/protocol.md) and the server are in; the web app, camera scoring and Docker setup are being added.

- Research: [`docs/research/`](docs/research/), starting with [Autodarts Lens and open-source alternatives](docs/research/autodarts-lens.md).
- Decisions: [`docs/decisions/`](docs/decisions/), covering the name, licenses, first-version scope and steel-tip focus.

## Development

You need Node.js 24 or newer and pnpm (`corepack enable` sets it up).

```sh
pnpm install
pnpm check   # lint, format check, typecheck, unit tests and build
```

Run `pnpm check` before opening a pull request and paste its summary into the description.

### End-to-end tests

```sh
pnpm --filter @knurl/web exec playwright install chromium   # once
pnpm e2e    # builds everything, then plays games with a scoreboard and a remote in two browsers
```

### Working on the web app

Run the server and the Vite dev server side by side; Vite proxies `/api` and `/ws` to the server on port 8080:

```sh
pnpm --filter @knurl/server dev     # terminal 1
pnpm --filter @knurl/web dev        # terminal 2, then open the URL Vite prints
```

### Running the server

```sh
pnpm build
node apps/server/dist/main.js     # or, while developing: pnpm --filter @knurl/server dev
```

The server is configured with environment variables (empty values count as unset):

| Variable           | Default         | Meaning                                                                                                                                    |
| ------------------ | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `PORT`             | `8080`          | HTTP and WebSocket port                                                                                                                    |
| `HOST`             | `0.0.0.0`       | Address to listen on                                                                                                                       |
| `DATABASE_PATH`    | `data/knurl.db` | SQLite file (`:memory:` for a throwaway database)                                                                                          |
| `PUBLIC_DIR`       | none            | Built web app to serve (`apps/web/dist`)                                                                                                   |
| `LOG_LEVEL`        | `info`          | `debug`, `info`, `warn` or `error`                                                                                                         |
| `TRUST_PROXY`      | `true`          | Trust `X-Forwarded-For` from a reverse proxy. Set `false` when the server is reachable directly, so clients cannot spoof their IP address. |
| `ROOM_TTL_DAYS`    | `30`            | Delete rooms unused for this many days, with their games; `0` keeps them forever                                                           |
| `ROOMS_PER_MINUTE` | `10`            | Rooms one IP address may create per minute                                                                                                 |

## License

Knurl's code is licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0). If you run a modified version of Knurl as a network service, you must offer its source code to the people who use it.

The detection model will be released under Apache-2.0 and the training dataset under CC BY 4.0; see [decision 0003](docs/decisions/0003-model-apache-dataset-cc-by.md).
