# OpenDartboard bridge

[OpenDartboard](https://github.com/OpenDartboard/OpenDartboard) is an open-source scorer: a Raspberry Pi Zero 2 W with three cameras that reports each dart over a WebSocket. It has no game app of its own yet. This bridge plays its darts into a Knurl room, so the TV and phones run the game while OpenDartboard does the scoring.

It's a small Node script with no dependencies, built on the [reference detector](../detector). It isn't part of OpenDartboard, and the OpenDartboard project doesn't maintain or endorse it.

## Run it

You need Node 22 or later on any machine that can reach both the OpenDartboard station and the Knurl server: the Pi itself, or a PC or home server on the same network.

1. Start OpenDartboard as its README says (`opendartboard --autocams`).
2. Open a Knurl room on the TV and note the room code.
3. Run the bridge:

   ```sh
   node examples/opendartboard-bridge/bridge.mjs \
     --opendartboard ws://opendartboard.local:13520/scores \
     --knurl https://knurl.example \
     --room K7QP2M
   ```

   `--opendartboard` defaults to `ws://opendartboard.local:13520/scores`. `--name` sets what the TV shows as the camera (default "OpenDartboard").

4. Start a game on the TV or a phone and throw. The TV shows "Camera: OpenDartboard" as the connected camera.

Why a separate process: a Knurl page served over https can't open a plain `ws://` connection to the Pi, because browsers block that mixed content. So nothing in the Knurl web app can read OpenDartboard directly.

## What it does

| OpenDartboard `score`              | Knurl                                            |
| ---------------------------------- | ------------------------------------------------ |
| `S1`–`S20`, `D1`–`D20`, `T1`–`T20` | the same segment                                 |
| `BULL` (inner bull)                | `DB` (50)                                        |
| `OUTER` (outer bull)               | `SB` (25)                                        |
| `MISS`                             | `MISS`                                           |
| `END` (the board is clear)         | a takeout, only when the current visit has darts |

- `confidence` is passed on. `position` is in camera pixels, not board millimetres, so these darts score normally but don't appear on heatmaps.
- `END` comes whenever the board turns clear, also when nothing was scored (when OpenDartboard starts, or after darts that bounced out). A takeout then would end a visit with no darts and pass a player by. So the bridge only sends it when Knurl's current visit has darts. A player whose darts all bounced out presses Next on a phone.
- Every dart and takeout carries `op` and `expect` (see the [reference detector](../detector)). If someone presses Next or Undo on a phone in between, Knurl refuses the stale command instead of scoring it for the wrong player. The bridge logs it.
- It reconnects to both sides by itself: to OpenDartboard with backoff (its API leaves that to clients), and to Knurl as the reference client does.

## Known limits

- If OpenDartboard reports a dart again (after one fell out, for example), Knurl gets it twice. Fix it on a phone with Undo or by tapping the dart.
- OpenDartboard scores one board. Run one bridge per board and room.
- Tested against a stand-in server that sends OpenDartboard's documented messages ([API](https://github.com/OpenDartboard/OpenDartboard/blob/main/docs/api.md)), not against a real station.

Licence: AGPL-3.0, like the rest of Knurl. OpenDartboard is GPL-3.0; the two are separate programs talking over a network.
