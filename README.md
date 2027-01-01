# Knurl

An open-source, self-hostable darts website with your phone as the companion.

## Vision

Knurl aims to make automatic dart scoring available to anyone with a steel-tip dartboard and a phone. The goal is that the phone you already own watches the board and scores your throws, while the website runs the games, tracks your stats and lets you play others. The camera isn't good enough for that yet: for now you tap in each dart on your phone, and [camera scoring](#camera-scoring) is an experiment that you can try. The code, the detection model and the game protocol are open, so you can run it on your own hardware and the community can improve it together. Knurl is the grip pattern machined into a tungsten dart barrel, hence the name.

## Quick start

Run your own Knurl with Docker:

```sh
git clone https://github.com/Zaybrah/knurl.git
cd knurl
docker compose up -d
```

Open `http://<this machine>:8080` on a TV or laptop and press **Create room**. Scan the QR code with your phone and choose **Remote** to score by tapping the board. Camera scoring is experimental and [not good enough yet to rely on](#camera-scoring). See [Self-hosting](docs/self-hosting.md) for HTTPS options, configuration, backups and updates.

## Status

Work in progress towards the first playable version. Local play works: rooms joined by QR code, a scoreboard and a phone remote, X01 and Cricket, plus practice games (Checkouts, 121, Weakest doubles, Bob's 27, Around the Clock, High score, Halve it and Shanghai), a computer to play X01 against, with tap-the-board scoring and corrections, stats, and Docker self-hosting. The game messages are an open, documented [event protocol](docs/protocol.md) with JSON Schemas, so any detector (a DIY camera rig, for example) can score into a room; [`examples/detector`](examples/detector) has a small client to start from, and [`examples/opendartboard-bridge`](examples/opendartboard-bridge) connects an [OpenDartboard](https://github.com/OpenDartboard/OpenDartboard) station.

### Camera scoring

Tapping the board always works. Scoring with the phone's camera is an experiment that you can try, and it isn't good enough yet to rely on:

- **On 27 photos of a real board that it wasn't trained on, it got about 4 in 5 darts right, but it made a mistake in about half of the turns.** That is 61 of 74 darts right, 4 darts that weren't there, and a mistake in 13 of 26 turns. The model before it got 60, 7 and 12. Those photos were taken by hand, of three darts at once. It is one board, so yours can do better or worse.
- **On pictures that a phone on a stand saved in two games at that same board, it got 263 of 282 darts right, and saw 20 that weren't there.** The model before it got 257 and 34. That was measured afterwards, and not during a game, so check every turn.
- **On photos of 14 other real boards, with made-up darts, it got about 7 in 10 darts right.** The model before it got a few less, and saw nearly twice as many that weren't there.
- **Darts close together are still hard.** Within a centimetre of another one, you often have to tap a dart in yourself.
- **On its test photos it gets 96% right,** but those are of boards it was trained on. Pictures of more real boards would help.

It needs the [camera model](docs/self-hosting.md#camera-model-experimental) on the server and HTTPS. You choose it on the camera page, and you can correct every dart.

[Two or more phones](docs/self-hosting.md#two-or-more-phones) can watch the same board, and each dart then counts once. That works with simulated cameras, but nobody has tried it with two real phones yet.

A camera phone can also [show the board on the TV](docs/self-hosting.md#the-camera-on-the-tv), beside the score: live video, straight from the phone to that screen. It's off until someone turns it on.

### Read more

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
pnpm --filter @knurl/web exec playwright install chromium firefox   # once
pnpm e2e    # builds everything, then plays games with a scoreboard and a remote in two browsers
```

To smoke-test a running deployment instead (for example after a deploy), point the tests at it. Each run creates 12 rooms; a deployment allows 10 per minute from one address, so when the tests hit that limit they wait as long as the server says (up to a minute) and carry on:

```sh
E2E_BASE_URL=https://knurl.example.com pnpm --filter @knurl/web exec playwright test play
```

To run the suite as on a slow phone network, delay every message from the server:

```sh
E2E_LATENCY_MS=300 pnpm --filter @knurl/web e2e
```

### Checking an upgrade

When a change bumps the protocol or the service worker, check what a page that stays open during the deploy does. Build the old version in a separate checkout, build this one, then:

```sh
cd apps/web
OLD_DIR=../../../knurl-old node scripts/upgrade-check.mjs
```

It opens a TV on the old build with a game in progress and swaps the server to this build on the same port and database. The old TV must show the reload notice instead of stale scores, and one reload must land on the new build.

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

| Variable                   | Default                               | Meaning                                                                                                                                                                                                                                          |
| -------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PORT`                     | `8080`                                | HTTP and WebSocket port                                                                                                                                                                                                                          |
| `HOST`                     | `0.0.0.0`                             | Address to listen on                                                                                                                                                                                                                             |
| `DATABASE_PATH`            | `data/knurl.db`                       | SQLite file (`:memory:` for a throwaway database)                                                                                                                                                                                                |
| `PUBLIC_DIR`               | none                                  | Built web app to serve (`apps/web/dist`)                                                                                                                                                                                                         |
| `LOG_LEVEL`                | `info`                                | `debug`, `info`, `warn` or `error`                                                                                                                                                                                                               |
| `TRUST_PROXY`              | `1`                                   | Reverse proxies in front of the server: a hop count (`1` for one proxy such as Traefik or Caddy), `true` to trust the whole `X-Forwarded-For` header, or `false` when the server is reachable directly, so clients cannot fake their IP address. |
| `ROOM_TTL_DAYS`            | `30`                                  | Delete rooms unused for this many days, with their games; `0` keeps them forever                                                                                                                                                                 |
| `ROOMS_PER_MINUTE`         | `10`                                  | Rooms one IP address may create per minute                                                                                                                                                                                                       |
| `READS_PER_MINUTE`         | `120`                                 | Requests about rooms, past games and stats one IP address may make per minute                                                                                                                                                                    |
| `HELLO_TIMEOUT_SECONDS`    | `30`                                  | How long a WebSocket may stay open before it joins a room (sends `hello`). Matches the web app's longest wait for a handshake, so slow links still join                                                                                          |
| `PENDING_SOCKETS_TOTAL`    | `500`                                 | WebSockets, across all addresses, that may be open before joining a room; one address may have 20. More are closed with `1013` (try again later)                                                                                                 |
| `LOG_CLIENT_ADDRESS`       | `truncated`                           | How the request log shows client addresses: `truncated` (the network only: /24 for IPv4, /48 for IPv6), `none`, or `full`                                                                                                                        |
| `CAMERA_ON_TV`             | `true`                                | Whether a camera phone may [show the board on the TV](docs/self-hosting.md#the-camera-on-the-tv). It stays off until someone turns it on at the phone. `false`: the switch isn't there at all.                                                   |
| `TWO_HOMES`                | `false`                               | Whether two homes can [play one match](docs/self-hosting.md#playing-from-two-homes), each at its own board. New, so it is off until you set `on`.                                                                                                |
| `TRAINING_CODE`            | none                                  | For [collecting pictures and camera logs](docs/self-hosting.md#training-pictures) to train the camera model, with phones you choose. A private code of at least 20 random characters; without it, this doesn't exist on your server.             |
| `TRAINING_MAX_MB`          | `2000`                                | The most room those pictures may take, in the folder `training` beside the database                                                                                                                                                              |
| `TRAINING_ASK`             | `false`                               | `true`: the camera page [asks everybody](docs/self-hosting.md#ask-everybody) whether their pictures may train and test the camera model. Needs `TRAINING_CODE`                                                                                   |
| `TRAINING_VISITORS_MAX_MB` | `1000`                                | The most room for what those phones send, apart from `TRAINING_MAX_MB`                                                                                                                                                                           |
| `TRAINING_AI`              | none                                  | The companies behind an AI service that you let look at those pictures and logs, such as `Company A and Company B`. [Every question](docs/self-hosting.md#ask-everybody) before a yes names them                                                 |
| `TRAINING_MIN_FREE_GB`     | 5, or 10% of the disk if that is more | Saving pictures also stops when less than this is free on the disk                                                                                                                                                                               |

## Privacy

What Knurl stores and logs, and what self-hosters control: [docs/privacy.md](docs/privacy.md).

## License

Knurl's code is licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0). If you run a modified version of Knurl as a network service, you must offer its source code to the people who use it.

The [detection model](https://github.com/Zaybrah/knurl/releases/tag/model-v0.5.0), and the [model that checks which number is the 20](https://github.com/Zaybrah/knurl/releases/tag/check-20-v0.1.0), are released under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); versions of the first one up to 0.3.0 are under Apache-2.0. They are trained on the [DeepDarts dataset](https://dx.doi.org/10.21227/05e7-xs69) by William McNally (CC BY 4.0), on [pictures of made-up boards](spike/detection/made_up) that Knurl makes itself, and on photos of real boards with a free licence, 100 for the first one and 94 of those for the second: 84 from [DartScribe](https://huggingface.co/datasets/geforcefan/dartscribe) by Ercan Akyürek (CC BY-SA 4.0), and 16 by others. All makers are in the [credits of the models](docs/model-credits.md), and the choice of the licence is in [decision 0008](docs/decisions/0008-model-cc-by-sa.md). No pictures that Knurl collected from players were used to train them. Pictures from players are only used with permission, for training and testing the model, and are not published; see [decision 0007](docs/decisions/0007-own-pictures-private.md).
