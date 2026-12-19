# Knurl event protocol v0

Status: draft. Version 0 can still change; breaking changes bump the version number in `hello`.

Knurl's screens (camera, scoreboard, remote) and any third-party detector or display talk to a Knurl server over one WebSocket per screen. Only small JSON events travel, never video. The machine-readable definition is the zod schemas in [`packages/protocol`](../packages/protocol/src/schemas.ts); this document describes them.

## Conventions

- **Transport:** WebSocket at `/ws` on the Knurl server, one JSON object per text frame.
- **Segments** use standard notation: `S1`–`S20` (single), `D1`–`D20` (double), `T1`–`T20` (treble), `SB` (single bull, 25), `DB` (double bull, 50) and `MISS`.
- **Board coordinates** are millimetres on the board face, with the bull at the origin, x to the right and y **downwards** (image orientation). The outer edge of the double ring is at 170 mm. Coordinates are optional, but `x` and `y` must be given together. When present they feed heatmaps and accuracy stats.
- **Rooms** are identified by a 4–12 character code (letters and digits, case-insensitive). Create one with `POST /api/rooms`.
- **Request ids:** any client message may carry an `id` (string). If the message causes an error, the error echoes the id.

## Roles

| Role         | Typical device                            | Allowed commands   |
| ------------ | ----------------------------------------- | ------------------ |
| `scoreboard` | TV or laptop                              | all game commands  |
| `remote`     | phone in your hand                        | all game commands  |
| `camera`     | phone watching the board, or any detector | `throw`, `takeout` |

## Client → server

### `hello`

Must be the first message. Joins a room with a role.

```json
{ "type": "hello", "protocol": 0, "room": "K7QP2M", "role": "remote", "name": "Gerrit's phone" }
```

The server answers with `welcome`, then `members` and `state`.

### `game.start`

Starts a new game in the room, replacing any unfinished one.

```json
{ "type": "game.start", "config": { "kind": "x01", "players": ["Ann", "Bob"], "startScore": 501, "inMode": "straight", "outMode": "double" } }
{ "type": "game.start", "config": { "kind": "cricket", "players": ["Ann", "Bob"], "mode": "standard" } }
```

1–6 players, names of 1–24 characters. Defaults: `inMode` `straight`, `outMode` `double`, `mode` `standard`. `outMode` `double` finishes on a double or the double bull. `master` also allows trebles, and `straight` allows any segment. In cut-throat Cricket, extra marks score points for the opponents who have not closed that number.

### `throw`

One dart, for the current player.

```json
{ "type": "throw", "dart": { "segment": "T20", "x": 1.8, "y": -102.4, "confidence": 0.93 }, "source": "knurl-onnx" }
```

`source` is `manual` (the default) for taps, or the id of the detector that saw the dart. A turn takes at most three darts. After three darts or a bust, the turn is closed and further throws are rejected with `turn-closed` until a `takeout`. A checkout ends the game: after it, throws and takeouts are rejected with `game-finished`.

### `takeout`

The darts were pulled from the board: the turn ends and the next player is up. Darts not thrown in the turn count as misses.

```json
{ "type": "takeout" }
```

### `correct`

Replaces any dart in the game: `turn` is the 0-based turn number in the game, `index` the dart in that turn (0–2).

```json
{ "type": "correct", "turn": 4, "index": 1, "dart": { "segment": "S20" } }
```

The game is recomputed from the corrected darts. If a corrected dart now busts or wins, later darts in that turn are dropped, and a win also drops the later turns. If a past turn is no longer closed, it is filled with misses.

### `undo`

Removes the last dart, or, at the start of a turn, undoes the takeout (and the misses it filled in).

### `game.abandon`

Ends the current game without a winner.

## Server → client

### `welcome`

```json
{ "type": "welcome", "protocol": 0, "room": "K7QP2M", "clientId": "c_3f9a", "role": "remote" }
```

### `members`

Sent to everyone in the room whenever someone joins or leaves.

```json
{
  "type": "members",
  "members": [
    { "clientId": "c_3f9a", "role": "remote", "name": "Gerrit's phone" },
    { "clientId": "c_81d0", "role": "scoreboard" }
  ]
}
```

### `state`

Sent on join and after every change. `seq` increases with each change in the room. `game` is `null` when no game has been started.

```json
{
  "type": "state",
  "seq": 12,
  "game": {
    "id": "g_7d2c",
    "config": {
      "kind": "x01",
      "players": ["Ann", "Bob"],
      "startScore": 501,
      "inMode": "straight",
      "outMode": "double"
    },
    "turns": [
      [{ "segment": "T20" }, { "segment": "T20" }, { "segment": "S20" }],
      [{ "segment": "S5", "x": -20.1, "y": -80.3 }]
    ],
    "summary": {
      "turnIndex": 1,
      "currentPlayer": 1,
      "round": 1,
      "turnClosed": false,
      "finished": false,
      "winner": null,
      "scores": [361, 496]
    }
  },
  "cause": {
    "command": { "type": "throw", "dart": { "segment": "S5", "x": -20.1, "y": -80.3 }, "source": "manual" },
    "by": { "clientId": "c_3f9a", "role": "remote" }
  }
}
```

- `turns` is the authoritative game: the darts of each turn, where turn `t` belongs to player `t % players.length` and the last turn is the current one. Darts filled in by a takeout carry `"auto": true`.
- `summary` gives simple consumers the essentials. `scores` holds the remaining score per player for X01, and points per player for Cricket. Anything else (Cricket marks, checkout suggestions, stats) can be derived from `turns` with the rules engine in `packages/rules`.
- `cause` is the command that produced this state, and who sent it. It is absent on join.

### `error`

```json
{ "type": "error", "code": "turn-closed", "message": "This turn is complete; take the darts out first", "id": "42" }
```

If a message fails validation, the error still echoes its `id` when it had one (a string of up to 64 characters).

Codes: `bad-message`, `not-joined`, `no-room`, `forbidden`, `no-game`, `invalid-config`, `game-finished`, `turn-closed`, `no-such-dart`, `nothing-to-undo`.

## Detectors

A detector is anything that scores darts: manual taps, the phone camera model, a DIY camera rig. In the web app, detectors implement the `Detector` interface from `@knurl/protocol/detector` and the camera role turns their events into `throw` and `takeout` messages. Outside the web app, a detector can speak the WebSocket protocol directly with role `camera`.

```ts
type DetectorEvent =
  | { type: "dart"; dart: { segment: string; x?: number; y?: number; confidence?: number } }
  | { type: "takeout" }
  | { type: "status"; status: "starting" | "ready" | "no-board" | "error"; message?: string };

interface Detector<Video = unknown> {
  readonly id: string; // "manual", "knurl-onnx", ...
  readonly label: string;
  readonly needsCamera: boolean;
  start(ctx: { video: Video | null; emit(e: DetectorEvent): void; signal: AbortSignal }): Promise<void>;
  stop(): Promise<void>;
}
```

In the browser, `Video` is the camera's `HTMLVideoElement`. The types are generic so the package does not depend on DOM types.

A model that only finds the board and the dart tips in a single frame implements the simpler frame-level contract. `fromFrameDetector` wraps it as a `Detector`: it runs the model on camera frames (one at a time, at most `maxFps`) and a `TurnTracker` turns the per-frame tips into events. A tip seen in 3 consecutive frames, and not within 10 mm of a dart already counted, is a new dart. With the board visible and no tips for 5 frames after at least one dart, the turn is a takeout. Starting the detector again stops the previous loop, and after a failed frame the status returns to `ready` (or `no-board`) on the next good frame.

```ts
interface FrameResult {
  boardFound: boolean;
  darts: Array<{ boardX: number; boardY: number; segment: string; confidence: number }>;
}

interface BoardFrameDetector<Frame = unknown> {
  detect(frame: Frame): Promise<FrameResult>; // Frame is the HTMLVideoElement in the browser
}
```
