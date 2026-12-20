# Reference detector

A detector is anything that scores darts: the Knurl camera page, a DIY camera rig, an OpenDartboard station. This folder holds a small client that joins a Knurl room as a `camera`, as an outside detector would. Copy it, or read it alongside [Writing a detector](../../docs/protocol.md#writing-a-detector).

- [`knurl-detector.mjs`](knurl-detector.mjs): the client, about 200 lines with no dependencies. It runs in Node 22 or later, or in a browser (also on a plain-http page).
- [`cli.mjs`](cli.mjs): plays darts typed on the keyboard, or piped in, into a room.

[`../opendartboard-bridge`](../opendartboard-bridge) uses this client to connect an OpenDartboard station.

## Try it

Start a Knurl server (see the main README), create a room on the TV, and start a game from a phone. Then:

```sh
node examples/detector/cli.mjs http://localhost:8080 K7QP2M "Test rig"
```

Type one dart per line (`T20`, `S5`, `D16`, `SB`, `DB`, `MISS`, or `25` and `50` for the bulls), and `takeout` when the darts come out of the board. The TV scores them and shows "Test rig" as the connected camera. It works from a pipe too:

```sh
printf 'T20\nT20\nT20\ntakeout\n' | node examples/detector/cli.mjs http://localhost:8080 K7QP2M
```

It exits with 0 when every dart and takeout was scored, and with 1 when some weren't (no game in the room, or refused by the server) or the room can't be joined.

## Use it in your own detector

```js
import { connectDetector } from "./knurl-detector.mjs";

const knurl = connectDetector({
  server: "https://knurl.example",
  room: "K7QP2M",
  name: "Garage rig",
  source: "garage-rig",
  log: console.log,
});

// When your detector sees a dart (board millimetres: bull at 0,0, x right, y down, double ring edge at 170 mm):
knurl.dart("T20", { x: 2.4, y: -101.8, confidence: 0.97 });
// When the darts are taken out:
knurl.takeout();
```

What the client does for you:

- **Waits for the room's state.** Darts and takeouts given before the first `state` arrives are held, not lost. If that state says no game is running, they're dropped with a log line, and `dropped` counts them.
- **Says where each dart was made.** Every dart and takeout carries an `op` (sent again unchanged after a reconnect) and an `expect`: the game, the turn and the darts already in it. If someone pressed Next or undid a dart on a phone in between, the server refuses the command with `game-moved` instead of putting the dart on the wrong player. The client logs the refusal and drops it.
- **Waits after a takeout.** It holds later darts until the takeout's state arrives, because the next turn isn't always the next number (Bob's 27 passes players who are out).
- **Reconnects** with backoff, telling the server which commands it had sent (`pending` in `hello`), so nothing is applied twice and nothing is lost. It stops when the room doesn't exist (`4404`), is full (`4429`), or the server speaks another protocol version (`4426`).
- **Notices dead connections** by sending `ping` every 10 seconds.

What it doesn't do: start games, correct or undo darts. A `camera` may only send `throw` and `takeout`; the TV and phones do the rest.

Licence: AGPL-3.0, like the rest of Knurl. You don't need any of this code to talk to Knurl: the protocol is documented, and a client in any language works.
