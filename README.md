# Knurl

An open-source, self-hostable darts website with your phone as the companion.

## Vision

Knurl aims to make automatic dart scoring available to anyone with a steel-tip dartboard and a phone. The phone you already own watches the board and scores your throws, or acts as a remote and scoreboard, while the website runs the games, tracks your stats and lets you play others. Everything is open: the code, the detection model, the training data and the game protocol, so you can run it on your own hardware and the community can improve it together. Knurl is the grip pattern machined into a tungsten dart barrel, hence the name.

## Status

Research is done; a detection spike comes next. There is no application code yet.

- Research: [`docs/research/`](docs/research/), starting with [Autodarts Lens and open-source alternatives](docs/research/autodarts-lens.md).
- Decisions: [`docs/decisions/`](docs/decisions/), covering the name, licenses, first-version scope and steel-tip focus.

## Development

You need Node.js 24 or newer and pnpm (`corepack enable` sets it up).

```sh
pnpm install
pnpm check   # lint, format check, typecheck, unit tests and build
```

Run `pnpm check` before opening a pull request and paste its summary into the description.

## License

Knurl's code is licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0). If you run a modified version of Knurl as a network service, you must offer its source code to the people who use it.

The detection model will be released under Apache-2.0 and the training dataset under CC BY 4.0; see [decision 0003](docs/decisions/0003-model-apache-dataset-cc-by.md).
