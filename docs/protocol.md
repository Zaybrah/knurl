# Knurl event protocol v4

Knurl's screens (camera, scoreboard, remote) and any third-party detector or display talk to a Knurl server over one WebSocket per screen. Only small JSON events travel, never video. This document is the specification. The zod schemas in [`packages/protocol`](../packages/protocol/src/schemas.ts) are the reference implementation, and two JSON Schemas are generated from them for other languages:

- [`client-message.schema.json`](../packages/protocol/schema/client-message.schema.json): what a client may send. Fields with a default are optional.
- [`server-message.schema.json`](../packages/protocol/schema/server-message.schema.json): what the server sends.

The JSON Schemas can't express two rules: a dart's `x` and `y` must be given together, and room codes are case-insensitive. To write a detector, start at [Writing a detector](#writing-a-detector); [`examples/detector`](../examples/detector) has a small client to copy.

## Versions

The version is the `protocol` number in `hello` and `welcome`. A client on another version is closed with `4426`: it should tell its user to update or reload.

- **Not breaking, same version:** new optional fields in any message, new optional client messages, new server message types, new error codes, and looser limits. (An older server answers a client message it doesn't know with `bad-message`; ignore that for an optional one.) Clients must ignore fields, message types and error codes they don't know (Knurl's own pages ignore a message they can't read), and the server ignores unknown fields in client messages.
- **Breaking, new version:** removing or renaming anything, a new required field, a new value where there is a fixed list, such as the `result` of an `ack` (a page that is already open drops the whole message), a changed meaning or shape (such as a turn that can be something other than a list of darts), a new game kind (every client reads the config in `state`; the games of the kind `practice` are the exception, see [`games`](#hello)), or anything an existing client would read wrongly.

History: version 1 replaced version 0 when `state` started carrying only the current leg. Version 2 added visits entered as a total (`visit`), which changed the shape of a turn in `state`. Version 3 added practice games (`clock` and `bobs27`), new kinds of game config that older clients can't read. Version 4 added checkout practice (`checkout`). The newer practice games came without a new version: they are one kind, `practice`, and the server only sends one to a page of Knurl that says it can show it.

## Conventions

- **Transport:** WebSocket at `/ws` on the Knurl server, one JSON object per text frame.
- **Segments** use standard notation: `S1`–`S20` (single), `D1`–`D20` (double), `T1`–`T20` (treble), `SB` (single bull, 25), `DB` (double bull, 50) and `MISS`.
- **Board coordinates** are millimetres on the board face, with the bull at the origin, x to the right and y **downwards** (image orientation). The outer edge of the double ring is at 170 mm. Coordinates are optional, but `x` and `y` must be given together. When present they feed heatmaps and accuracy stats. Send them at full precision: the server stores and broadcasts them rounded to 0.1 mm (the echoed command in `cause` too). The `segment` is what scores, so decide it from the exact point before sending.
- **Rooms** are identified by a 4–12 character code (letters and digits, case-insensitive). Create one with `POST /api/rooms`.
- **Request ids:** any client message may carry an `id` (string). If the message causes an error, the error echoes the id.

## Roles

| Role         | Typical device                            | Allowed commands                                                                                                        |
| ------------ | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `scoreboard` | TV or laptop                              | all game commands                                                                                                       |
| `remote`     | phone in your hand                        | all game commands                                                                                                       |
| `camera`     | phone watching the board, or any detector | `throw`, `takeout` (and `camera.status`). For a person on that phone, with `"source": "manual"`: `correct` and `remove` |

## Client → server

### `hello`

Must be the first message. Joins a room with a role.

```json
{ "type": "hello", "protocol": 4, "room": "K7QP2M", "role": "remote", "name": "Gerrit's phone" }
```

The server answers with `welcome`, then `members` and `state`. A client that has throws, visits or takeouts still on their way adds `"pending": ["<op>", …]` (see [Queued commands](#queued-commands-op-and-expect)).

**`games`** (optional) names the games that this page can show: `x01`, `cricket`, `clock`, `bobs27`, `checkout`, and `practice ` with the `game` for each of the newer practice games, such as `practice 121`. Knurl's own pages say it. A page with `"moves": true` is closed with `4426` when the room has a game that isn't in its list, or when such a game begins: then it reloads. Without a list it can show the first five. **A detector needn't say anything:** it gets every game, sends the same in each of them, and can leave out a `config` that it doesn't know.

### `ping`

`{ "type": "ping" }`, allowed at any time, also before `hello`. The server answers `{ "type": "pong" }`. Browsers cannot send WebSocket ping frames, so clients use this to notice a dead connection quickly: Knurl's web app pings every 4 seconds while the page is visible, and treats a socket whose ping has gone unanswered for 8 seconds as lost. A hidden page does not ping (browsers run its timers about once a minute), and pings at once when it is visible again, allowing 3 seconds for that answer.

### `camera.status`

Optional, for a camera that scores by itself: whether it can see the board now. With several cameras the server then knows which ones to wait for, and the screens can show it.

```json
{ "type": "camera.status", "status": "watching", "view": "k3f97c" }
```

- `status` is `starting`, `watching`, `no-board` (it can't see the board now), `error`, or `off` (it stopped scoring by itself).
- Send it when it changes, at most once a second, and every 3 seconds. After 8 seconds of silence the server takes the camera for one that isn't watching.
- `view` is the `view.id` the camera sends with its darts (see [Several cameras](#several-cameras-view)), so it is recognised after a reconnect.
- `"doubtsDartsOut": true` means that it no longer sees the darts that it counted, and doesn't know whether they are out. Send it as soon as that starts, also within a second of the last status: then another camera that did see them come out needn't be kept waiting. Leave it out when that is over. A dart that you report also ends it. People hear nothing of it, and `asksDartsOut` counts as a doubt too.
- `"asksDartsOut": true` means that for a few seconds now it hasn't known whether the darts are out, for example because it hardly saw them. Then don't send a `takeout`: it would end the turn. When no other camera sees them either, people are asked to press Darts out or Next ([`dartsOut`](#state)). Leave it out when that is over: when you see a dart again or somebody in front of the board, and after anything that changes the darts of the turn. The screens show a question only for the visit in which it began, so after a new dart, Next or an undo leave it out first, and ask again if you still have to.
- `seq` (optional, with `asksDartsOut`): the `seq` of the last `state` you had when you began to ask. With it a question that arrives late never shows in a later turn.
- `"doubtsTwenty": true` means that the camera isn't sure which number is the 20, for example because the phone doesn't stand straight. It doesn't count then, so send `starting` with it: no other camera waits for it, and the screens ask people to check the phone. Leave it out when that is over.
- `"leavesTurn": 7` (a turn number, as in `summary.turnIndex`) means that the camera counts nothing more in that turn and doesn't end it, because darts can have come out while it didn't look, or not well enough. For example when it starts in the middle of a turn: the turn has darts in the score, and the board is empty. People finish that turn; the screens say so when no other camera is `watching`. Send `starting` with it, and leave it out from the next turn on.
- `"missesDart": 7` (a turn number) means that the camera left out a new dart in that turn, because nobody saw the board for a while and it can be anyone's, because it was thrown too early, in the computer's turn before it, or because it is close to one that only just came out, after a person had ended that turn: then it can be the old one. The darts after it count as always, so keep sending `watching`. The screens ask people to look whether a dart is missing in the score, when no other camera is `watching` that can have counted it. Leave it out while the turn has a dart that you didn't count yourself, because someone tapped it or another camera counted it: also when that was before you saw this one. And when the turn has three darts or is over, and when the board is empty. Not when you count the next dart: the one that you left out is still missing.
- `"asksEmpty": true` means that for a while now (15 seconds on Knurl's own page) you have seen something in the board that should be out, such as a dart from before the game, or one that isn't there. Send it with `starting` when you count nothing until it is out, and with `watching` when you do count, but not every dart. It changes nothing in the score: it only tells the others at this board that somebody has to look. Leave it out as soon as the board is empty, or somebody said that it is.
- `"video": true` means that someone turned on this phone's camera for the TV (see [`video.signal`](#videosignal)). The camera that began to say so last is the one. When it stops, leaves or turns `off`, no other camera takes its place by itself. **Stop saying it as soon as `members` shows another camera with it.** After a lost connection you are a new device, and would take the place back without anyone asking for that.

- `"measuresBull": true` means that this camera also sends its darts while people [throw for the bull](#throwing-for-the-bull). Without it nobody waits for them.

There is no answer. When a status changes, everyone gets `members` with it. In a busy room that can take until your next status: it draws on the same limit as the commands, and darts go first.

If people only tap on your camera page, send `off` once after joining. Otherwise the server takes it for a camera that may see the board.

### `video.signal`

Only when the server says `"video": true` in [`welcome`](#welcome): it can be turned off with `CAMERA_ON_TV=false`.

Live video of the board goes straight from a camera phone to a screen, over WebRTC. The server never sees it; it only passes on what the two need to find each other.

```json
{ "type": "video.signal", "to": "c_81d0", "data": { "kind": "offer", "call": "k3f97c", "sdp": "v=0\r\n…" } }
```

| `kind`    | From   | More                                                 | Means                                                                  |
| --------- | ------ | ---------------------------------------------------- | ---------------------------------------------------------------------- |
| `offer`   | Camera | `sdp`                                                | How the phone wants to send, with all its addresses in it              |
| `answer`  | Screen | `sdp`                                                | The screen's answer to that                                            |
| `stops`   | Camera | `reason`: `slow`, `no-board`, `paused` or `leg-over` | The pictures stop, and why. Sent before they do                        |
| `resumes` | Camera |                                                      | They go on                                                             |
| `cant`    | Screen | `reason`: `unsupported` or `no-room`                 | This browser can't show live video, or has no room for it in this game |
| `shows`   | Screen | `on`                                                 | Whether the picture is on the screen now. `false` when it was lost     |

- `to` is the `clientId` of the other device, from [`members`](#members). It has to be in the same room: a screen for the camera with `"video": true`, and that camera for a screen.
- `call` is 1 to 16 letters and digits, new for each offer. The other messages carry the `call` of the offer they are about. Ignore one about an earlier call.
- **Check `from` as well as `call`.** The server sets `from`, so it is always right, but any screen in the room can send a message to the camera.
- **Repeat `shows` with `true` every 10 seconds** while the picture is there. A message can be dropped, so a camera stops believing it after 25 seconds without one.
- `sdp` is at most 1,000 lines and 12,000 characters, also after the server has gone through it, and a whole message at most 16 KB: a longer one closes the connection. **Only addresses that work inside a home are passed on.** The server leaves out all others and everything behind `typ host`, and writes the lines `o=`, `c=` and `a=rtcp:` itself. Do the same with what you send and receive (`homeOnly` in `packages/protocol`), and use no STUN or TURN server. That doesn't keep the video in one house: a VPN can connect two.
- One device may send 20 of these a minute, and one IP address 100. They don't draw on the room's limit for darts.
- **There is no answer.** What can't be passed on is dropped: beyond a limit, to a device that has gone or doesn't read, or from a camera that isn't the one for the TV any more. An odd message gets `bad-message`.
- Nothing of it is kept or logged.

### `count.offer`, `count.answer` and `count.signal`

Only when the server says `"counts": true` in [`welcome`](#welcome). It goes with `CAMERA_ON_TV`, because these messages pass on the same kind of addresses. Knurl's own pages don't use them yet.

A screen on a computer can look at the pictures of a camera phone and tell it where it sees darts. The pictures go straight from the phone to that computer, over WebRTC, and never through the server. **The phone stays the camera:** only the phone sends `throw`, `takeout` and `camera.status`.

```json
{ "type": "count.offer", "state": "offers", "key": "pV3…" }
{ "type": "count.answer", "name": "q7K…", "yes": true }
{ "type": "count.signal", "to": "c_81d0", "data": { "kind": "offer", "call": "k3f97c", "sdp": "v=0\r\n…" } }
```

- **`count.offer`** is for a screen. `can`: this computer may be able to. `offers`: somebody there asked for it. `off`: neither. The answer to `offers` is [`count.offered`](#countoffered-and-countpair). Keep its `key` in that tab and send it along the next time, also after each new connection.
- **`count.answer`** is for a camera: yes or no to the computer with this `name`. Send it again after each new connection, because the server keeps nothing. The computer needn't be there yet.
- **`count.signal`** goes between a phone and the computer that it said yes to. `offer` comes from the phone. `answer`, or `cant` with `reason` `unsupported` or `busy`, comes from the computer. `call`, `sdp`, the limits and the missing answer are as for [`video.signal`](#videosignal), and the two count together for the limits.
- A device may send 20 of the first two in a minute. More are dropped, without an error.
- During a [test evening](self-hosting.md#test-evenings) no computer counts.

### `game.start`

Starts a new game in the room, replacing any unfinished one.

```json
{ "type": "game.start", "config": { "kind": "x01", "players": ["Ann", "Bob"], "startScore": 501, "inMode": "straight", "outMode": "double" } }
{ "type": "game.start", "config": { "kind": "cricket", "players": ["Ann", "Bob"], "mode": "standard" } }
{ "type": "game.start", "config": { "kind": "clock", "players": ["Ann"], "mode": "doubles" } }
{ "type": "game.start", "config": { "kind": "bobs27", "players": ["Ann"] } }
{ "type": "game.start", "config": { "kind": "checkout", "players": ["Ann"], "range": "mid", "seed": 2961573 } }
{ "type": "game.start", "config": { "kind": "practice", "game": "checkouts", "players": ["Ann"], "range": "all", "turns": 3, "seed": 2961573 } }
{ "type": "game.start", "config": { "kind": "practice", "game": "121", "players": ["Ann"] } }
{ "type": "game.start", "config": { "kind": "practice", "game": "doubles", "players": ["Ann"] } }
{ "type": "game.start", "config": { "kind": "practice", "game": "shanghai", "players": ["Ann", "Bob"] } }
```

1–6 players, names of 1–24 characters. `legs` makes it a match: first to that many legs (1–11). Defaults: `legs` 1, `inMode` `straight`, `outMode` `double`, `mode` `standard`. `outMode` `double` finishes on a double or the double bull. `master` also allows trebles, and `straight` allows any segment. In cut-throat Cricket, extra marks score points for the opponents who have not closed that number.

**`"bull": true`** in the config of X01 or Cricket: people throw for the bull first, and whoever is closest starts. The server then starts no game yet: see [Throwing for the bull](#throwing-for-the-bull). It needs at least two people. Not yet with the computer, or in a match between two homes. The field is optional, and an older server leaves it out: then the first player starts.

**The computer** can be one of the players in X01 and Cricket, with at least one person: `"computer": { "player": 1, "average": 40 }` in the config. `player` is its index in `players`, and `average` is how good it is: what it scores with three darts on average in 501, a whole number from 20 to 100. In Cricket it is about as good as a person with that average: some 1.4 marks per round for 40, and 2.9 for 80. That is an estimate. There it closes 20 down to 15 and then the bull, and scores when it is behind. Its name is an ordinary name and says nothing. Its darts can't be corrected. The field is optional: a page that doesn't know it shows a usual player.

The server throws for it, so it plays whichever screens are open, and stops while nobody is connected:

- Its first dart comes 2 seconds after its turn begins, the others 1.5 seconds apart. The next player is up 2 seconds after its last dart, without a `takeout` from anyone. The `state` after each of these has no `cause`.
- **Nothing else counts in its turn.** A `throw`, `visit` or `takeout` of a person is refused with `turn-closed`. What a camera reports gets an [`ack`](#ack) with `late`, or without an `op` also `turn-closed` for a dart. The server does remember that the board is empty. With more people than one, somebody can throw a whole visit in its turn, or a part of one while the camera is offline. When those darts come out, nobody knows who throws next: then nothing that a camera reports counts until a person ends the turn. Not when they are all darts of the turn before, which people tapped or another camera saw, and this camera sees only now.
- When someone pressed Next while a camera still sees the darts of the turn before, it waits: at most 10 seconds, or until one camera saw them come out, no camera sees them any more, or a person sends another `takeout` (answered with an `ack`). Meanwhile the `state` has `waitsForDarts`.
- After a leg that it won it waits for a person's `takeout`, as after every leg. A camera's takeout doesn't start the next leg then.
- The same dart of the same game always lands in the same place, also after an `undo` or a restart of the server.

Practice games:

- **`clock`** (Around the Clock): each player hits 1 to 20, then the bull, one hit per target. `mode` says which hits count: `any` (default; any segment of the number), `doubles` or `trebles` (the bull: the double bull in both). The first to hit the bull wins the leg. `legs` works as in X01.
- **`bobs27`** (Bob's 27): everyone starts on 27 and plays 21 rounds, one per visit, at D1 to D20 and then the double bull. Each hit adds the double's value; a round without a hit subtracts it. A player at 0 or below is out: their turns are closed at once, with no darts, and the next player's turn starts by itself (no `takeout` needed). A turn sat out like that is an empty list in `turns`; a past empty turn is never a round of misses (a `takeout` writes the misses out), so a correction that brings a player back leaves those rounds unplayed, and the player resumes at their next round. The game ends when everyone has played every round or is out; the highest score wins. On a tie, `winner` is the first of the tied players in throwing order; the past-games list marks a tie with `tie`. Always a single leg (`legs` must be 1).
- **`checkout`** (checkout practice): every player gets the same `rounds` finishes (default 10, at most 30), one visit each, under double out. `range` picks them: `low` 2–60 (default), `mid` 61–100, `high` 101–170, leaving out numbers three darts can't finish. `seed` (a whole number from 0 to 4294967295, required) deals them: `checkoutTargets` in `packages/rules` turns a config into its finishes, so every client sees the same numbers. A visit ends at the checkout, a bust or the third dart. The game ends when everyone has had every finish; most checkouts wins, with ties as in Bob's 27. A rematch deals new finishes. Always a single leg.
- **`practice`** is the kind of the newer ones, and `game` says which. Always a single leg.
  - **`checkouts`**: as `checkout`, with two more settings. `range` can also be `all` (2–170), and `turns` (1 to 3, default 1) is how many turns there are for each finish. Players take turns as in X01, each at their own finish. After a bust the same number is left as at the start of that turn. Once a finish is made or its turns are over, that player's next turn is at their next finish. Somebody who has had all of them is skipped, as in Bob's 27.
  - **`121`**: everyone starts at 121, with three turns for each number. After a finish the next number is one higher, without one it is one lower. After ten numbers each the game is over, and the highest finish wins. A tie on 0 means that nobody made one.
  - **`doubles`** (weakest doubles): ten visits, each at one double, and every hit counts one. The server picks the doubles when the game begins and puts them in `config.deals`, one for each player: `{ "doubles": ["D7", …], "weakest": [{ "double": "D7", "darts": 14, "hits": 2 }] }`. `weakest` are the ones that looked weakest in the statistics of that room, with what was thrown at them before. It is empty when too little is known: then all are at random. What a client sends in `deals` is ignored. Everybody has their own doubles, so with more players `winner` means nothing.
  - **`high-score`**: ten visits, and every point counts. The most points win.
  - **`halve-it`**: everyone starts with 40 points. Nine visits, at 15, 16, any double, 17, 18, any treble, 19, 20 and the bull. Each dart in the target adds its points. After a visit without any, the score is halved, with half a point rounded up. The most points win.
  - **`shanghai`**: seven visits, the first at the 1, the second at the 2, and so on. Only that number counts, with its double and treble. A single, a double and a treble of it in one visit win at once, whatever the scores are. Otherwise the most points win.
  - **A correction can change which number somebody was at.** Then the turns after it go, from the first one of that player with darts in it, and they throw those again: no dart ever counts at a number that nobody aimed at.
- In practice games a dart's `marks` is 1 when it hit what the player aimed at (in checkout practice: the dart that checked out), so stats can show a hit rate.

### `throw`

One dart, for the current player.

```json
{ "type": "throw", "dart": { "segment": "T20", "x": 1.8, "y": -102.4, "confidence": 0.93 }, "source": "knurl-onnx" }
```

`source` is `manual` (the default) for taps, or the id of the detector that saw the dart. A turn takes at most three darts. After three darts or a bust, the turn is closed and further throws are rejected with `turn-closed` until a `takeout`. A checkout ends the game: after it, throws and takeouts are rejected with `game-finished`.

### `visit`

The current player's whole visit as a total, for players who score a visit as one number ("100") instead of dart by dart. X01 only, and only in a turn with no darts yet.

```json
{ "type": "visit", "visit": { "total": 100, "darts": 3 } }
{ "type": "visit", "visit": { "total": 40, "darts": 2 } }
{ "type": "visit", "visit": { "total": 0, "darts": 3, "bust": true } }
```

`darts` is 3, or fewer for a checkout. The turn is then closed, as after three darts: a `takeout` moves on. The server refuses, with `invalid-visit` and a message for the player, a total that cannot be what happened:

- a total no three darts score (163, 166, 169, 172, 173, 175, 176, 178, 179, anything over 180);
- a total that does not finish but has fewer than 3 darts;
- a total that would bust (send `"bust": true` with total 0 instead), or a bust where none is possible (from 182 or more);
- a checkout that the given darts cannot make under the game's out rule (170 in 2 darts, 100 in 1), including bogey numbers (159, 162, 163, 165, 166, 168, 169 on a double out);
- with double in, a total that cannot start with a double.

Which darts hit is not known, so an entered visit counts toward darts thrown, points, averages, best visit, tons and 180s, but not toward segment counts, the heatmap, checkout attempts or checkouts. If correcting an earlier dart leaves a score that an entered checkout no longer finishes, or that an entered total would bust, that visit becomes a bust.

### `takeout`

The darts were pulled from the board: the turn ends and the next player is up. Darts not thrown in the turn count as misses.

```json
{ "type": "takeout" }
```

`source` (optional): `manual` when a person tapped it, also on a camera's own screen.

### `correct`

Replaces any dart in the game: `turn` is the 0-based turn number in the game, `index` the dart in that turn (0–2).

```json
{ "type": "correct", "turn": 4, "index": 1, "dart": { "segment": "S20" } }
```

The game is recomputed from the corrected darts. If a corrected dart now busts or wins, later darts in that turn are dropped, and a win also drops the later turns. So does a leg that isn't won any more: the turns after it go, and that leg goes on with the player who seemed to win it. Otherwise their darts could go to another player. If a past turn is no longer closed, it is filled with misses. Darts of a turn that goes like that can still be in the board: until a camera has seen it empty, nothing that a camera reports counts for the turn that is back, and that takeout doesn't end it. `dartsLostBy` in `packages/rules` says beforehand how many later darts a correction takes away.

- `was` (optional): the game, and the darts of that turn as the sender showed them: `{ "game": "g_7d2c", "darts": ["S20", "S5"] }`. When the turn no longer begins with these, it is another dart by now. Then nothing changes, and the sender gets `no-such-dart`. Darts that were added after them don't matter.
- `source` (optional): `manual` when a person did it. A `camera` may only send this command with it.
- `takesNone` (optional): `true` refuses the correction with `no-such-dart` when it would take away darts that were thrown after this one. For a page that didn't ask people about that: a dart can be on its way when they press.

### `remove`

Takes out something that was never a dart, for example a logo that a camera took for one. `turn`, `index`, `was`, `source` and `takesNone` are the same as for `correct`.

```json
{ "type": "remove", "turn": 4, "index": 1 }
```

In the turn that is on, the darts after it move up, and there is room for one more. An earlier turn is over: there it becomes a miss, with the same consequences as a `correct` to `MISS`. A camera that still sees it doesn't bring it back.

The `state` that follows has a `cause` that every page knows: `undo` for the turn that is on, and `correct` to `MISS` for an earlier one. With the `undo` comes `"noDart": { "segment": "S11", "x": -129.0, "y": 1.2 }` in `cause`, the dart that was taken out. A camera uses it to not count that place again, and to make room for one more dart. Every camera at that board gets it, also one that didn't count it; in a match between two homes those at the other board don't.

### `undo`

Removes the last dart or entered visit, or, at the start of a turn, undoes the takeout (and the misses it filled in), going back past any turns sat out in Bob's 27. In a game with the computer it goes back past the computer's whole turn, also during it, to the last turn of a person; without one the answer is `nothing-to-undo`. Darts inside an entered visit cannot be corrected.

```json
{ "type": "undo", "seen": { "game": "g_7d2c", "turn": 15, "darts": 1 } }
```

`seen` (optional) is how far the game was on the screen of who pressed it: the game, the turn and the darts in it, as in `expect` below. When somebody threw or ended a turn since, the undo would take that back, so it is refused with `game-moved`. Unlike `expect` it also fits when the game went back since then: two quick presses take back two darts. The computer's darts don't matter.

### `game.abandon`

Ends the current game without a winner.

### `bull`

While people [throw for the bull](#throwing-for-the-bull), what a person says. Every role may send it.

```json
{ "type": "bull", "bull": "g_91ab", "round": 0, "does": "starts", "player": 1 }
```

- `bull` and `round` are the ones on the screen. When something else is on by now, it is refused with `game-moved`.
- `does` is `starts` (this `player` was closest: a place in `config.players`), `again` (the ones that the server `asks` about throw again), `skip` (the first in the list starts, at once), `now` (the game begins without waiting any longer, once somebody `starts`) or `setup` (no game begins, and the setup gets the same names and settings).

### Queued commands: `op` and `expect`

A phone keeps scoring while its connection is gone, and sends its throws, visits and takeouts once it is back. So that such a command is never applied twice, and never lands somewhere other than where it was meant to go, `throw`, `visit` and `takeout` may carry two extra fields:

```json
{
  "type": "throw",
  "id": "9f2c41aa07be13d5e0",
  "op": "9f2c41aa07be13d5e0",
  "dart": { "segment": "T20" },
  "expect": { "game": "g_7d2c", "turn": 15, "darts": 1, "after": "51ab3e09c2d4f6a781" }
}
```

- `op` is the command's own id, the same every time it is sent. The server remembers the last 128 ops of each game, also after everyone has left the room. A command with an op it already applied changes nothing; the server answers `{ "type": "ack", "op": "…" }`.
- `expect` is where the command was made: the game, the turn (global index) and the darts already in that turn (for an entered visit, its `darts`). If the game has moved on (another device threw, undid or started a new game), the command is refused with `game-moved`. `after` is the op of the command it was queued after: it is refused unless that one was applied, so everything queued behind a refused command is refused too, even where its position happens to fit again.
- In `hello`, `pending` lists the ops the client sent without seeing them applied. Only the last 64 are checked (a longer list is trimmed, never refused); older ones are acked when sent again. The first `state` then carries `applied`: those that were. The client drops them, sends the others again in order, and shows anything refused.
- A state produced by a command with an op carries it in `cause.command.op`.

Use `id` = `op`, so a refusal (an `error` with that `id`) can be matched to the command.

### Several cameras: `view`

Any number of cameras can watch the same board. The server compares where each one saw a dart and counts each dart once. A camera says who it is with `view`, on its `throw` and `takeout`:

```json
{
  "type": "throw",
  "id": "a1f3",
  "op": "a1f3",
  "dart": { "segment": "T20", "x": 2.4, "y": -101.8, "confidence": 0.97 },
  "source": "garage-rig",
  "view": { "id": "k3f97c0b52d1", "visit": 4, "dart": 1, "seq": 1766487301412 },
  "expect": { "game": "g_7d2c", "turn": 15, "darts": 1 }
}
```

- `view.id` is a random id (at most 64 characters). Keep it across reconnects, so the server knows which darts you already reported. Make a new one whenever you start looking from scratch and will report the darts in the board again. The server never passes it on: anyone who knows it can speak for your camera, so make it hard to guess.
- `view.visit` starts at 0 and goes up by one after each takeout you see. The takeout itself still has the old number. If you see an empty board before your first dart, start at 1: then your darts can't be ones from before you started.
- `view.dart` (optional, on a `throw`): which dart of this visit it is for you, 1 for the first. Count only darts you sent for this game, so not practice darts from before it. With it the server still knows after a restart that a dart is new.
- `view.seq` (optional): the `seq` of the last [`state`](#state) you had received when you saw it. Keep it as it was when you send something later or again. With it the server knows what people did since: see [below](#darts-from-a-camera-that-was-offline).
- `view.over: true` (optional, on a `takeout`): these are the darts of an earlier turn, because a person ended that one before they came out. Whoever is up may have tapped in darts that you didn't see, so it doesn't end an unfinished turn: the answer is [`late`](#ack). It does end a complete one. Send it when a person ended the visit and you haven't seen a new dart since.
- If people can also tap darts on the camera's own screen, send `view` (`id` and `visit`) on those too, with `"source": "manual"`. They count as tapped by a person, and the server knows that this camera already knew about them.

**A camera that is alone** scores as if there was no merging: every dart it reports counts. There are three exceptions: a dart someone tapped before the camera reported it, darts sent again with a new `view.id` after a reload, and [darts from while it was offline](#darts-from-a-camera-that-was-offline) in a visit someone has touched. "Alone" means that no other camera is watching (see [`camera.status`](#camerastatus)). A camera that never sends its status counts as watching when it is connected and has reported a dart in this turn or the one before.

What the server does when more cameras watch:

- **The first report of a dart counts at once.** Another camera's report of the same dart adds nothing. Two reports are the same dart when they are within 15 mm and this camera hasn't used that dart for an earlier report, so two darts close together still count as two.
- **A second new dart from the same camera within a second** is held while another camera is watching, until that one reports it too: it is often a flight or barrel.
- **If two cameras each report one new dart within 2 seconds, 15 to 30 mm apart,** they count as one, at the more confident reading, until one camera has reported both.
- **Every camera that saw a dart has a say in its segment.** When their readings are within 10 mm, the dart goes to the segment of the average position. So near a wire it goes to the side on which it was seen furthest. Further apart, the most confident reading decides. Without positions, the segment that most cameras gave. Only when the segment changes does the game change; the position in the score then becomes the average too.
- **Not when it isn't sure which dart a camera means.** With another dart so close that this can be a reading of it, a camera has no say until it has reported both. Darts from while it was offline have none.
- **A camera may change a dart only in the first 2 seconds after it was first counted.** The `state` then has a `correct` as its `cause`, and the camera's answer is an [`ack`](#ack) with `merged`. A game that seemed won can go on again this way, or the other way around.
- **People go first.** A dart someone tapped, corrected or undid is never changed or added again by a camera. A tapped dart that a camera also reports counts once. A camera's correction that would make a win or a bust, and so take away a dart that a person tapped or corrected after it, isn't made either.
- **A `view.visit` belongs to the turn of its first report** (`expect.turn`). Anything later in it never touches another turn, so a second camera's takeout doesn't pass a player by. If that turn is undone, the visit moves back to the turn before it. `expect.darts` is not checked.
- **A dart of the last game isn't counted in a new one** that someone starts while it is still in the board. In the first 5 seconds of a game, a dart where the last turn had one is that dart, if the camera that reports it hadn't reported it before.
- **The first takeout ends a complete visit** (three darts, bust or won). In a visit with fewer than three darts it waits while another camera is watching and still sees darts (see [`camera.status`](#camerastatus)), but at most 5 seconds. The visit ends sooner when that camera sees them come out too, doubts whether they are out, loses the board or leaves, or when the camera that took out sees a dart that isn't one of that visit: that one is for the next player. A person's Next always ends it at once.
- **A takeout by mistake** is withdrawn when the camera reports darts of the visit again while it waits. If the visit had already ended, those darts are ignored in the first 5 seconds after its takeout, as long as another camera in the room never saw them come out.
- **A dart that was undone** stays out, unless the camera has seen an empty board since: then it is a new dart.
- **A fourth dart in a visit** isn't counted, but everyone is told: see `fourthDart` in [`state`](#state).

When the game doesn't change, the answer is an [`ack`](#ack) with a `result`, not an error.

#### Darts from a camera that was offline

Darts and takeouts that a camera saw while it was offline still count when they arrive, if nobody touched that visit since. They are held to one more rule, because someone may have typed them in meanwhile:

- **If a person tapped, corrected or undid a dart of the visit after the camera saw its dart,** the camera's dart can confirm one that is in the score, but it isn't added (`late`).
- **If a dart of the visit was turned away like that,** the camera's takeout from that time doesn't end the visit (`late`), unless the visit is complete. Someone presses Next. What the camera sees after that is for the next player.
- **Behind a report that was refused** for another reason, such as a takeout that came second, the rest of the queue can confirm darts too, but adds none and ends no visit. The refused takeout may never have happened, and then these are an earlier player's darts. This is only while another camera is in the room, other than one that says `off`: that one sees the real darts and takeouts itself.
- **What the camera sees once it is back** counts as usual.

They all arrive at once, so the rules above that look at time ("within a second", "within 2 seconds") don't apply to them. Changes in a turn that was undone afterwards don't count as changes.

This needs `view.seq`. The server compares it with the `seq` of the person's change:

- A camera that stayed connected may have sent its dart just before it heard of the change. So it counts as usual when the change is at most 2 seconds old, by the server's clock.
- Without `view.seq`, or when the person's change was before a server restart, the dart counts as usual.

Without `view` a detector that is alone works as before, also after a reconnect or a server restart. Its takeout never waits. Next to other cameras its darts are matched too, but after a reconnect the server doesn't know which ones it had already reported. Send `source`: a `throw` without it counts as tapped by hand. Without `x` and `y`, darts are matched by segment, or by a neighbouring segment.

## Server → client

### `welcome`

```json
{ "type": "welcome", "protocol": 4, "room": "K7QP2M", "clientId": "c_3f9a", "role": "remote" }
```

`"video": true` is in it when this server passes on [`video.signal`](#videosignal). For a camera, `"asksPictures": { "room": true }` can be in it: Knurl's own camera page may then ask whether the phone's pictures may train and test the camera model. `"ai"` in it names the AI services that look at them too. Other cameras don't need it. `"counts": true`: see [`count.offer`](#countoffer-countanswer-and-countsignal).

### `members`

Sent to everyone in the room whenever someone joins or leaves, or a camera's status changes. A camera that sends [`camera.status`](#camerastatus) has `"camera": { "status": "watching" }`, and also `"pictures": true` in it while it saves [training pictures](self-hosting.md#training-pictures). `"video": true` is in it for the one camera that is for the TV.

A screen on a computer that can look at a phone's pictures has `"counts": {}`, and with `"number"` and `"name"` in it when it offers that. A camera has `"countedBy": { "name": "…", "yes": true }` with the last answer that somebody gave there.

On a [test evening](self-hosting.md#test-evenings) the message also has `"testEvening": true`. People then score by hand: the server doesn't count what a camera reports. From a camera, only a `throw` or `takeout` with `"source": "manual"` counts then. Anything else gets `{ "type": "ack", "op": "…", "result": "late" }`. A camera needn't send them.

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

Sent on join and after every change. `seq` increases with each change in the room, including across server restarts, but it can jump: use it only to order states, not to count changes. `game` is `null` when no game has been started.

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
      "outMode": "double",
      "legs": 2
    },
    "firstTurn": 15,
    "turns": [
      [{ "segment": "T20" }, { "segment": "T20" }, { "segment": "S20" }],
      { "total": 100, "darts": 3 },
      [{ "segment": "S5", "x": -20.1, "y": -80.3 }]
    ],
    "legs": [{ "winner": 0, "turns": 15 }],
    "previous": {
      "turn": 14,
      "player": 0,
      "leg": 0,
      "scored": 40,
      "bust": false,
      "win": true,
      "legWinner": 0,
      "closed": true,
      "darts": [{ "segment": "D20", "points": 40, "marks": 0, "remainingBefore": 40 }]
    },
    "earlier": [
      {
        "darts": 23,
        "scored": 501,
        "first9Darts": 9,
        "first9Scored": 261,
        "bestTurn": 140,
        "bestTurnMarks": 0,
        "tons": 2,
        "maxes": 0,
        "checkoutAttempts": 2,
        "checkouts": 1,
        "marks": 0
      },
      {
        "darts": 21,
        "scored": 380,
        "first9Darts": 9,
        "first9Scored": 201,
        "bestTurn": 100,
        "bestTurnMarks": 0,
        "tons": 1,
        "maxes": 0,
        "checkoutAttempts": 0,
        "checkouts": 0,
        "marks": 0
      }
    ],
    "summary": {
      "turnIndex": 17,
      "currentPlayer": 1,
      "round": 1,
      "turnClosed": false,
      "finished": false,
      "winner": null,
      "scores": [401, 356],
      "legsToWin": 2,
      "leg": 1,
      "legsWon": [1, 0],
      "legWinner": null
    }
  },
  "cause": {
    "command": { "type": "throw", "dart": { "segment": "S5", "x": -20.1, "y": -80.3 }, "source": "manual" },
    "by": { "clientId": "c_3f9a", "role": "remote" }
  }
}
```

A game is a match of one or more legs, and its full record is every turn (its darts, or an entered visit), all legs in a row. A state carries only the **current leg**, so its size does not grow with the length of a match:

- `firstTurn` is the global index of the first turn in `turns`, the first turn of the current leg. Turn numbers in commands (`correct`) and in `previous` are global.
- `turns` holds each turn of the current leg, the last one being the current turn: a list of darts, or an entered visit `{ "total", "darts", "bust"? }` (see [`visit`](#visit)). Darts filled in by a takeout carry `"auto": true`. A turn summary (`previous`) of an entered visit has no `darts` and carries it in `entered`. In leg `l`, the turn `firstTurn + i` belongs to player `(l + i) % players.length`: the first thrower moves one place along each leg.
- `legs` lists the legs before the current one: who won each, and in how many turns. Its length is the current leg (0-based).
- `previous` is the turn before `firstTurn` (the end of the previous leg), with its scored darts, so screens can show and correct the last visit across a leg boundary. It is `null` in the first leg.
- `earlier` holds each player's totals over the earlier legs (darts, points, first-nine, best turn, tons, 180s, checkout attempts and checkouts, Cricket marks), so match stats need no old darts.
- `summary` gives simple consumers the essentials. `scores` holds, per player in the current leg: the remaining score for X01, points for Cricket, targets done for Around the Clock (21 at the end), the score for Bob's 27, checkouts made for checkout practice, the highest finish for 121 (0 without one), the darts that hit for weakest doubles, and the points for high score, halve it and Shanghai. Anything else (Cricket marks, checkout suggestions, stats) can be derived with the rules engine: `windowState(fromSnapshot(game))` from `packages/rules` and `packages/protocol` gives the same state as replaying the whole match.
- A match's result, and stats with a heatmap over every leg, come from `GET /api/rooms/:code/games/:id`. A game id alone shows nothing: every address needs the room code.
- `cause` is the command that produced this state, and who sent it. It is absent on join, when the computer threw or its turn ended, and when only `fourthDart`, `dartsOut` or `waitsForDarts` changed.
- `fourthDart` is the turn with three darts in which the cameras saw a fourth, so one of the three is probably wrong. It goes when a person changes a dart of that turn, when the cameras agree after all, and at the first dart of the next turn of a person. It is absent most of the time: also with one camera, when a person tapped or corrected a dart in that turn before, after the match and on a test evening.
- `dartsOut` is the current turn, when a camera asks whether its darts are out ([`camera.status`](#camerastatus)). The turn then won't end by itself, so screens can ask people to press Next. It goes at once when anything happens to the darts of that turn, when it ends, when no camera asks any more, or when another camera still sees the darts. Never without darts in the turn, in a turn of the computer, after a leg or a match, or on a test evening.
- `waitsForDarts` is the current turn, when that is the computer's and it hasn't begun because a camera still sees the darts of the turn before. Screens can ask people to take them out.

- `bull` is there while people [throw for the bull](#throwing-for-the-bull). There is no `game` then.

### `video.signal` from another device

`{ "type": "video.signal", "from": "c_3f9a", "data": { … } }`: the `data` of a [`video.signal`](#videosignal) for you, and the `clientId` it came from. Only a camera and a screen get these, and only from each other.

### `count.offered` and `count.pair`

- `{ "type": "count.offered", "number": 47, "name": "q7K…", "key": "pV3…" }`, to a screen that offers to look at a phone's pictures. `number`, from 10 to 99, is for people to compare on both screens, and no other computer in the room has it. `name` follows from the `key`. **A phone says yes to the name and not to the number,** because another computer can get the number later. The server makes the `key`. When another tab that is still there has the key that you sent, you get a new one: a browser can copy what a tab keeps. That answer can take 2 seconds.
- `{ "type": "count.pair", "with": "c_81d0", "name": "q7K…", "key": "Zt9…" }`, to a phone and the computer that it said yes to, each time that one of the two is new, and when a test evening ends. Nobody else gets this key. Once they are connected, the computer proves with it who it is, without sending the key itself.
- `{ "type": "count.signal", "from": "c_3f9a", "data": { … } }`: the `data` of a [`count.signal`](#countoffer-countanswer-and-countsignal) for you.

### `ack`

`{ "type": "ack", "op": "9f2c41aa07be13d5e0" }`: the server is done with this op. It had already applied it, or it is a camera's report that needs no change of its own, and then `result` says why:

- `merged`: the dart is already in the score, or was taken out by a person. If the report corrected a dart, the `state` with that change follows.
- `held`: not counted, unless another camera reports it too.
- `late`: its visit is over, or a person changed the visit since the camera saw it.

Without a `result` the command was already applied, or it is a takeout that waits for another camera that still sees darts. Then the visit ends within 5 seconds, unless you see the same darts again. There is nothing to send again.

### `error`

```json
{ "type": "error", "code": "turn-closed", "message": "This turn is complete; take the darts out first", "id": "42" }
```

If a message fails validation, the error still echoes its `id` when it had one (a string of up to 64 characters).

Codes: `bad-message`, `not-joined`, `no-room`, `forbidden`, `no-game`, `game-too-long`, `rate-limited`, `game-moved` (a queued command whose game moved on, see [Queued commands](#queued-commands-op-and-expect)), `invalid-config`, `game-finished`, `turn-closed`, `no-such-dart`, `nothing-to-undo`, `invalid-visit`.

## Throwing for the bull

After a `game.start` with `"bull": true` everybody throws one dart at the bull, in the order of the list. Whoever is closest starts the game. None of it is in the game, the statistics or the past games. Meanwhile `state` has no `game`, but this:

```json
{
  "type": "state",
  "seq": 14,
  "game": null,
  "bull": {
    "id": "g_91ab",
    "config": {
      "kind": "x01",
      "players": ["Ann", "Bob"],
      "startScore": 501,
      "inMode": "straight",
      "outMode": "double",
      "legs": 1,
      "bull": true
    },
    "round": 0,
    "throwers": [0, 1],
    "distances": [31, null],
    "measures": true,
    "up": 1
  }
}
```

- Players are places in `config.players`. `throwers` throw in this `round`, in that order. `distances` has for each player how far their last dart was from the middle, in mm, or `null`. More than 170 is beside the board.
- `measures`: a camera measures this round, and `up` is who throws now. Otherwise people have to say who was closest, with [`bull`](#bull). They can always do that, also when a camera measures.
- `asks`: these players are almost equally close (less than 8 mm apart), the cameras don't agree, or they saw more darts than there are people. The server waits for an answer.
- `clears`: `throwers` throw again as soon as the darts are out, because they were in the inner `bull`, a person said so after a question (`close`), or nobody hit the board (`missed`).
- `starts`: this player starts. The game begins by itself, with that player first in `players` and the others after them in the same order. That is 5 seconds after a person said it. With `measured` a camera decided it: then the game begins when the darts are out, after 5 seconds at least and 20 at most. Until then another `bull` can change it.
- **A camera** sends its `throw` and `takeout` as in a game, with `view`, a position, and in `expect` the `id` as `game` and the `round` as `turn`. It says `measuresBull` in its [status](#camerastatus). All darts of a round are one visit, so it only measures with two or three players. **Report one dart more than belongs in the round** when you see it: then one of them was no dart, or somebody threw twice, and the server asks. A camera's dart gets an `ack`, and no `cause`.
- **When no camera sees the board for 5 seconds,** or the server restarts, in a round with darts, people decide that round: nobody knows what the cameras missed. The same when two darts come within 2 seconds of each other.
- **After `setup`** there is no `bull` and no `game`, and `state` has the config in `setup`, for the form of a new game. Until a game begins.
- **It is over once nobody has been in the room for 20 minutes.** Before that, whoever comes back finds it as it was, and a result shows for the full time again.
- **Anything else is refused** with `game-moved`, also a `game.start` from a page that doesn't know this.

## Two boards

**Only on a server with `TWO_HOMES=on`,** which is off by default: otherwise it refuses a game with `boards`. In a match between two homes each home throws at its own board, in a room of its own. All of this is optional, and a room for one home never has it.

- **Each board has its own cameras and limits.** What a camera reports only counts in a turn at its own board. In a turn at the other one it gets an `ack` with `late`, or without an `op` a `turn-closed` for a dart, as in a turn of the computer. Each board has room for 16 connections and its own budget for commands.
- **`key`** in `hello` is the secret of one board, 16 to 64 characters. The server answers with `"board": 1` or `2` in `welcome`. A device that moves along or that somebody lets in gets a key of its own. One that scans the QR code gets the key of the device that shows it. After 20 wrong ones in a minute an address is closed with `1013` for each `hello` with another wrong one, until the minute is over. A right one always works. **Send no scores when you sent a `key` and got no `board`:** then the server doesn't know for which board they are. A device without a `key` only watches.
- **The camera on the TV** only goes to a screen at the same board. Each board has a picture of its own: `"video": true` in `members` is about your own board, and what is meant for the other one is dropped. A device without a board shows and sees none.
- **A computer that looks at a phone's pictures** only does that for a phone at the same board, and the other home hears nothing of it.
- **`members`** has `"boards": [{ "board": 1, "name": "Ann's board" }, …]`, and `board` for each device that has one.
- **`"boards": [1, 2]`** in the config of a game says at which board each player throws. A rematch keeps everyone at his own board. Two different boards only go in X01 and Cricket, without the computer.
- **Each home only scores for its own board.** A `throw`, `visit` or `takeout` while the other one is up is refused with `turn-closed`, and a correction of a dart of the other home with `no-such-dart`. An `undo` only takes back what is of the own board: as long as the other home has no dart in the score, that can also be the end of the own turn. One with a `seen` that has a dart in the turn of the other home was meant for that dart, so it is refused too. A device without a board may do nothing: `forbidden`.
- **`follows`** in `game.start` and `game.abandon` is the id of the game on the screen, or `null`. With another game by now it is refused with `game-moved`: both homes can press Rematch. The `takeout` that starts the next leg needs an `expect` for the same reason.
- **`takes`** in `correct` and `remove` is how many later darts people were asked about. When it would take away another number, it is refused with `no-such-dart`, and so is one without `takes` that would take away any.
- **A turn goes over by itself** 2 seconds after its third dart, a bust or an entered total, when the other board is up next. That `state` has no `cause`. A change in the turn starts the time again. A `takeout` for a turn that went over already gets an `ack` and changes nothing.
- **`waitsForNext`** in `state` is the current turn when it doesn't do that, because an `undo` brought it back. It waits for a `takeout`, or for a change in that turn. After a restart of the server it does go over.
- **A `correct` or `remove` gives the last turn back** when that one went over by itself, isn't full or a bust any more, and nobody has thrown since. `remove` then really takes the dart out: the `cause` is an `undo` with `noDart`.
- **What comes in for a turn that hasn't begun waits for it.** Only with an `op` and an `expect`, and only for a turn at the sender's own board:
  - a `throw`, `visit` or `takeout` with an `expect` for a later turn: a phone was offline, and the other home took its turn back meanwhile;
  - a `throw` from a camera with a `view`, when its board is up next and the turn at the other board is full, or was taken back.
- **A dart that a camera saw in the 2 seconds** and that only comes in after them counts too, in the turn that has begun. Its `expect` has to say that the turn before was full.
- **There is no answer while it waits.** It's handled when that turn begins, as if it came in then, and is answered then. A phone keeps it until that, and sends it again after a lost connection. It's dropped, with `game-moved` or for a camera `late`, when the leg is won or its win is taken back, or with a new game. What only cameras saw is also dropped when one of them sees the darts come out, unless the `takeout` of that turn waits too.
- **`"held": { "turn": 7, "darts": 2, "complete": true }`** in `state` is what waits for the first turn that has something. `complete`: with its `takeout`, or as a total. A dart that waited belongs to `turn`, also for `view.over`.
- **`"fourthDarts": [{ "turn": 6, "dart": { "segment": "T19", … } }]`** in `state` takes the place of `fourthDart`, because both homes can have such a turn: the one that is on, or the last one of the home that isn't up. It's there with one camera as well. A false third dart ends the turn, and the real one comes when the other home is up already. `dart` is the one too many. It goes when a person changes that turn, or when the next turn there begins.
- **`"dartsLeft": [1]`** in `state` are the boards where a camera still sees the darts of a turn that is over.
- **`{ "type": "match", "room": "Q4XN8T", "key": "…" }`** from the server means that this home plays a match with another one. Join that room, with this key. You only get it when your `hello` had `"moves": true`, and you get it again each time you come into the first room. **Without `room`** it means that the first home plays in its own room again: go back there. The server never says which room that is, so remember where you came from. A device of the first home that doesn't know it stays, and gets a `match` with the room where it is and no `key` when the others are back.
- **A device without a key asks for a board** with `{ "type": "board.ask", "board": 2 }`, and with `null` it stops asking. Then its entry in `members` has `"asks": { "board": 2, "from": 2 }`: somebody at board `from` has to say yes. That is the same board. For board 2 it is board 1 when nobody has been at board 2 for 2 minutes, and never the other way round: the devices of the first home get in through their own room. Without `from` nobody can say it now. Only that device and those who can answer get `asks`: remotes and screens at board `from`.
- **The answer** is `{ "type": "board.answer", "to": "<clientId>", "board": 2, "yes": true }`. The server checks who gives it. After a yes that device gets a `match` with the same room and a key: say `hello` again with it. After a no its `asks` goes away and no `match` comes. Then that device has `"denied": { "by": 2, "times": 1, "wait": 60000 }` in its own entry in `members`: board `by` said no, and in `wait` ms it can ask again. After the third no that isn't possible any more in this match. It counts for each address and match, also after coming in again. Another device at the same address can still ask while the first one is there. At most 10 questions a minute for each address. From the fourth on they count for the match too, where 30 a minute fit. A question too many is refused with `rate-limited`.
- **A device that board 1 let in at board 2** is a `"guest"` until somebody at board 2 says that it is theirs. Then its own entry in `members` has `"guest": true`. It only throws: its own darts, Next, Next leg, Undo, and fixing a turn of its board. It is refused with `forbidden` when it starts or ends a game or answers a question, it can't stop the match, and it doesn't count as somebody at board 2 who can say yes. It gets no camera picture either. There is one at a time: until it is gone, a yes of board 1 for another device is refused with `forbidden`, and the question stays.
- **The remotes and screens at both boards** then get `"guest": { "id": "…", "role": "remote", "connected": true }` beside `members`. `{ "type": "board.guest", "guest": "…", "ours": true }` makes it a device like the others, and only board 2 can send that. With `"ours": false` either board takes it out: its key doesn't work any more, and it is closed with `1013`. When it comes in again it has `denied` with `"out": true`. The remotes and screens at the other board, and the device that sent it, then get `{ "type": "board.out", "role": "remote", "by": 1 }`. Had somebody answered already? Then only the sender gets `{ "type": "board.kept", "theirs": true }`: nothing changed, and with `theirs` the other home said that it belongs to them.
- **Close code `4410`:** this was the room of a match, and it's closed for good. Don't reconnect.

## Limits and connection behaviour

- Messages are at most 16 KiB. Each connection may send about 10 messages per second, with bursts of up to 30; messages over the limit are dropped with a `rate-limited` error (sent at most once per second).
- A socket must send `hello` within 30 seconds (`HELLO_TIMEOUT_SECONDS`), as long as the web app waits for a slow handshake. One IP address may have at most 20 sockets open that haven't sent `hello`; more are closed at once with `1008`. Across all addresses at most 500 may wait (`PENDING_SOCKETS_TOTAL`); more are closed with `1013` (try again later). The per-address check comes first, so a socket from an address that already has 20 waiting gets `1008` either way.
- One IP address (an IPv6 /64 counts as one) may try to join at most 120 rooms that don't exist in a minute. After that every `hello` from it is closed with `1013` until the minute is over, also for a room that exists, so trying codes tells nobody which ones are right. An address can always go back to a room it was in within the last day.
- A room holds at most 16 connections.
- A leg can have at most 300 turns with one or two players, and 150 more for each further one: 900 with six. A whole match can have at most 1,500. A `takeout` beyond that is rejected with `game-too-long`.
- Game commands from all connections in a room share a budget of about 10 per second (bursts of up to 30); beyond that they get `rate-limited` ("This room is busy").
- The server pings every 30 seconds and drops sockets that did not answer the previous ping. Browsers and the `ws` library answer automatically.
- Close codes: `4400` no `hello` in time, `4404` unknown room, `4410` the room of a match between two homes that is over, `4426` the `hello` is for another protocol version (a page from before an update: reload it), or the room has a game that this page can't show ([`games`](#hello)). A `hello` for protocol 0 is not closed: it gets a protocol 0 `welcome`, a `state` with no game, and the error "Knurl was updated. Reload this page." every 3 seconds, and its commands are refused with that error, so pages opened before protocol 1 show their lobby with a reload notice, `4429` room full, `1008` too many sockets waiting to say `hello` from one address, `1013` try again later: too many are waiting from all addresses together, or this address tried too many rooms that don't exist, `1011` internal error.

## HTTP API

| Method and path                            | Returns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`                             | `{ "ok": true }` when the database answers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `POST /api/rooms`                          | `201 { "code": "K7QP2M" }`; at most 10 per minute per IP address (`429` beyond, with `Retry-After` in seconds)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET /api/rooms/:code`                     | live members and the current game snapshot                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET /api/rooms/:code/games`               | the room's 50 most recent games, newest first: `id`, `config`, `players`, `status`, `winner`, `tie` (only when the top score is shared: `{ players, score }`), `legsWon`, `darts` (thrown in the game) and `createdAt`/`updatedAt` (ms)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET /api/rooms/:code/games/:id`           | one of the room's games, with the fields above and `stats`: per-player stats over the whole match (heatmap included). `404` for a game of another room                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /api/client-errors`                  | `204`; a browser error report `{ message, stack?, route, version }` for the server log (see [self-hosting](self-hosting.md#errors-from-browsers)). Fields are capped, the body is at most 16 KB, `route` must be a route pattern such as `/r/:code/remote`, and there are at most 10 reports a minute per IP address (`429` beyond)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET /api/rooms/:code/stats/:playerId`     | one player's stats over their 200 most recent games in this room. Their darts against the computer count, but `games` and `wins` leave those games out, and the computer has no stats of its own. With `doubles` (darts aimed at each double where the target is known: X01 double-out finishes, Bob's 27, Around the Clock in Doubles, checkout practice, 121 and weakest doubles; `{ attempts, hits }` per double) and `history` (one `{ at, kind, value, darts }` per game, newest first: the X01 3-dart average, Cricket marks per round, the Bob's 27 score of a finished game, the Around the Clock hit rate in percent, or the share of finishes checked out in a finished checkout practice game, in percent). The other kinds are only there for finished games. `high-score` and `halve-it` have the points, and `shanghai` the share of darts at the number of the round in percent, with `"shanghai": true` for who threw one. Three more are in percent too: `checkout-turns` (checkout practice with more than one turn for each finish), `121` (the share of the ten numbers; with `highest`, the highest finish, if there was one) and `doubles` (the share of darts that hit; with `"weakest": true` when some were picked because they looked weak). `playerId` is the name as UTF-8 in base64url without padding (`playerId()` in `@knurl/protocol`), so names with `%` or `/` need no escapes in the path. Names are matched case-insensitively |
| `GET /api/rooms/:code/players/:name/stats` | the same, by plain name (older form; avoid for names with `%` or `/`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

The `GET` addresses under `/api/rooms` share a limit of 120 requests a minute per IP address (`READS_PER_MINUTE` on the server): `429` beyond, with `Retry-After` in seconds.

**Matches between two homes,** only on a server with `TWO_HOMES=on`. All are `POST`, with everything in the body, because an address ends up in logs. Keys and links are secrets: the server only gives each one once.

| Path                | Body                                                                              | Returns                                                                                                                                                                                    |
| ------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/api/matches`      | `{ home, name }`: the own room, and a name for its board of at most 20 characters | `201 { room, key, link }`. Counts as making a room. The devices in the own room hear `match`. Again before anybody has joined: a new link for the same room, and the old one stops working |
| `/api/matches/look` | `{ room, link }`                                                                  | `{ name, other?, joined, closed }`: the name of the first board, and of the other one once somebody has joined                                                                             |
| `/api/matches/join` | `{ room, link, name, leaves? }`                                                   | `{ key }` for board 2, only the first time. `leaves: { room, key }` is a match that this home made itself: it's closed if nobody has joined that one                                       |
| `/api/matches/home` | `{ room, key }` of board 1                                                        | `204`. The first home plays in its own room, and the match waits                                                                                                                           |
| `/api/matches/back` | `{ home }`                                                                        | `204`. The first home goes to its match again                                                                                                                                              |
| `/api/matches/stop` | `{ room, key }` of either board                                                   | `204`. The room closes for good, and everybody in it is closed with `4410`                                                                                                                 |

- **`/api/matches/at`** with `{ room, key }` of either board says where that device is: `{ board, names, playing, guest? }`. `names` are those of both boards, with `null` until somebody has joined. `guest`: it may only throw. For the others `letIn: { id, role }` is the device that board 1 let in at board 2.
- **`/api/matches/out`** with `{ room, key, guest }` takes that device out, as `board.guest` with `"ours": false` does. `guest` is its id. It answers `{ is }`: `"out"`, or `"theirs"` or `"answered"` when somebody was first and nothing changed.
- **`"twoHomes": {}`** in `welcome` means that this server has such matches.
- **`"waiting": { "name": "Bob's board", "connected": true }`** in `members` is only there in the first home's own room, while it plays there and its match waits. Without `name` nobody has joined yet. `connected`: a device of the other home is in the room of the match now.
- **`/api/matches/own`** with `{ home }` says which match that room has: `{ room, names }`, or `{}`. **`"stays": true`** with a new link leaves the devices where they are.
- Without `TWO_HOMES=on` all of these answer `404` with `"reason": "off"`.
- `409` has a `reason`: `playing` (only between games), `joined`, `same-name` or `not-here` (the room of a match can't have one itself). `410` is a match that is over, and `404` a wrong room, link or key.
- After 20 wrong links or keys in a minute, here and in `hello` together, an address gets `429` for each other wrong one until the minute is over. A right one always works. Apart from making a match, all of these count for the 120 requests a minute as well.
- **Past games:** those of a match also show in the first home's own room, with `"twoHomes": true`, and count in the statistics there. The room of the match only has its own, also after it is closed.
- When nobody of the other home was there for 12 hours, the first home's own room opens again by itself. `back` goes to the match again.

Player names are not accounts, so stats are scoped to a room. Rooms unused for 30 days are deleted with their games (configurable on the server).

## Detectors

A detector is anything that scores darts: manual taps, the phone camera model, a DIY camera rig. In the web app, detectors implement the `Detector` interface from `@knurl/protocol/detector` and the camera role turns their events into `throw` and `takeout` messages. It sends them with an `op` and `expect`, like a remote's queue, so a dart or takeout that crosses another device's Next is refused with `game-moved` instead of landing on the next visit or skipping a player. Other detectors should do the same. Outside the web app, a detector speaks the WebSocket protocol directly with role `camera`: see [Writing a detector](#writing-a-detector).

### Writing a detector

A detector only needs two commands, `throw` and `takeout`. The TV and phones start games and fix mistakes. [`examples/detector/knurl-detector.mjs`](../examples/detector/knurl-detector.mjs) does all of the following in about 200 lines of JavaScript with no dependencies.

1. **Get the room code** from the TV (or create a room with `POST /api/rooms`). Connect to `wss://<server>/ws` (`ws://` without TLS).
2. **Join as a camera:** `{ "type": "hello", "protocol": 4, "room": "K7QP2M", "role": "camera", "name": "Garage rig" }`. The TV shows the camera as "Camera: Garage rig". The server answers `welcome`, `members` and `state`. Keep the latest `state.game` (`null` until someone starts a game). Hold any darts until that first `state` has arrived: before it, you can't know the game or the turn.
3. **For each dart, send a `throw`** with the segment, and the board position in millimetres when you have it (see [Conventions](#conventions)). Add an `op` (a new random id per command, at most 64 characters, also used as `id`) and an `expect` saying where the dart was made:
   - `game`: `game.id`;
   - `turn`: `game.summary.turnIndex`;
   - `darts`: the darts already in the current turn, which is the last entry of `game.turns` (a list's length, or `darts` of an entered visit), plus your darts still on their way;
   - `after`: the op of your previous command still on its way, if any.

   ```json
   {
     "type": "throw",
     "id": "a1f3",
     "op": "a1f3",
     "dart": { "segment": "T20", "x": 2.4, "y": -101.8, "confidence": 0.97 },
     "source": "garage-rig",
     "expect": { "game": "g_7d2c", "turn": 15, "darts": 1 }
   }
   ```

4. **When the darts come out, send a `takeout`** in the same way. Then wait for the state it produces (`cause.command.op` is your op) before you send the next dart. The next turn isn't always the next number: Bob's 27 passes players who are out.
5. **Say which camera you are** with `view` (see [Several cameras](#several-cameras-view)), so your darts count once when a phone or another detector watches the same board.
6. **Handle the answers:**
   - a `state` whose `cause.command.op` is yours means the command was applied;
   - `ack` means the server is done with it: it had been applied already, or `result` says why nothing changed;
   - an `error` whose `id` is your op means it was refused:
     - `game-moved`: someone pressed Next or undid a dart on a phone in between. Drop the dart; don't send it again with a new `expect`, or it lands on the wrong player.
     - `turn-closed`: the visit already has three darts, or busted.
     - `no-game`: no game has been started.
     - `rate-limited`: you sent too much.

   Commands queued after a refused one are refused too.

7. **Reconnect** when the socket closes, except after `4404` (no such room), `4410` (the match is over), `4426` (another protocol version) or `4429` (room full). Put the ops you sent but never saw answered in `pending` in the new `hello`. The join `state` lists in `applied` those that were. Send the others again, unchanged, in order.
8. **Ping** with `{ "type": "ping" }` every few seconds and reconnect when no `pong` comes back. A socket on a lost Wi-Fi link can look open for minutes.

A detector that only reports segments, without positions, works fine: its darts just don't appear on heatmaps.

### The `Detector` interface (in the web app)

```ts
type DetectorEvent =
  | { type: "dart"; dart: { segment: string; x?: number; y?: number; confidence?: number }; newVisit?: true }
  // covered: the darts were hard to see, and somebody was in front of the board. over: a person had ended their visit
  | { type: "takeout"; covered?: true; over?: true }
  | { type: "unsure"; unsure: boolean } // from now on it doesn't know whether the darts are out, or that is over
  | { type: "aside"; aside: boolean } // it left out a new dart that can be anyone's, or the board is empty again
  | { type: "status"; status: "starting" | "ready" | "no-board" | "paused" | "error"; message?: string };

interface Detector<Video = unknown> {
  readonly id: string; // "manual", "knurl-onnx", ...
  readonly label: string;
  readonly needsCamera: boolean;
  start(ctx: { video: Video | null; emit(e: DetectorEvent): void; signal: AbortSignal }): Promise<void>;
  stop(): Promise<void>;
  visitOver?(early?: boolean): void; // a person ended the visit: what is in the board now is old. early: see below
  visitBack?(): void; // that was undone
  noDart?(dart): void; // a person says that this dart of the visit was never one: there is room for one more
}
```

In the browser, `Video` is the camera's `HTMLVideoElement`. The types are generic so the package does not depend on DOM types.

A model that only finds the board and the dart tips in a single frame implements the simpler frame-level contract. `fromFrameDetector` wraps it as a `Detector`: it runs the model on camera frames (one at a time, at most `maxFps`) and a `TurnTracker` turns the per-frame tips into events. In each frame, every dart already counted takes at most one tip within 10 mm of it. A tip that is left over in 3 consecutive frames is a new dart. Within 10 mm of a dart already counted, or of a more confident new tip, it also needs a confidence of at least 0.65 (`closeMinConfidence`) in each of those frames, because models often report a flight or barrel as a weak second tip there. If your model scores confidence differently, set that option to match. Of the tips that come into view within half a second of each other only the one that is the surest on average counts, because a model often reports one dart twice, or its shadow as well. Another one counts too when its average over its first half second is at least 0.45, or when it was 0.75 once. One that was left out counts after all when it gets 0.1 surer than it was in that half second: then a dart landed there. Nothing is left out in the first second after a start, after the board was out of view for half a second or after 2 seconds without a frame, because several darts can have landed by then, and also not when a frame takes longer than 250 ms. When a takeout ends the turn, one that was left out and was seen in the last 300 ms is old from then on, so it doesn't count for the next player. `onLeftOut` hears what doesn't count and because of what. With the board visible and no tips for 5 frames after at least one dart, the turn is a takeout. But when every dart of the visit was counted with a confidence below 0.5 (`sureConfidence`), they can have dropped out of sight while they are still in the board. Then it is only a takeout if the board was out of view for at least half a second since one of them was last seen, because somebody stood in front of it. Until then the visit goes on, and the tracker says `unsure`. Print outside the double ring, such as a logo or a number, can look like a dart: a place there where a tip is seen in the first 10 frames without anything inside the ring, or where one shows up and then stays away for 5 frames before it counts, is part of the board until the detector starts again. It never counts and never holds up a takeout. Any other tip outside the ring is a miss. So a model should give all tips it finds, not just three: the tracker uses the three most confident ones that are not print. When a person ends the visit (`visitOver`), the darts of the visit and all tips seen in the last 5 seconds are old, except a tip outside the ring that stayed below 0.5 and was too weak to count more than half of the time: that is print. They don't count for as long as they stay, and one can only count again after it was gone for 5 seconds and at least 5 frames, or once the board has been empty for 3 seconds and at least 5 frames. Time without the board in view doesn't count. A tip within 5 mm of print is that print: it doesn't keep an old dart in the board, nor the board from being empty. For this, a tip outside the ring that is too weak to count in the first 10 frames is print too. Before the first new dart, a tip that shows up within 20 mm of an old one that is out of sight is that same dart, pushed aside. Until the darts are out, so is one that shows up within 20 mm of print. The next new dart then starts a new visit without a takeout (`newVisit`), unless the board was seen empty first: that is a takeout with `over`, which says nothing about the visit that is on by then. When a person says that a dart was never one (`noDart`), the visit has room for one more, and the place is marked: a tip within 5 mm of it doesn't count. One that is at least 0.1 surer than what was there does: that is a dart. When what is there slowly gets surer, the mark goes along, but only with what is still there when the darts were just taken out: at any other moment it can be a real dart. A marked place outlives the visit. It is forgotten a minute after the last tip within 5 mm of it, also one that is too weak to count, and at once after a frame with `moved`, which says that the phone or the board was put somewhere else. When another camera counted that dart, this one only marks the place if it sees something there that isn't a dart of its own. With `visitOver(true)` nothing counted in that visit, as in a turn of the computer: a dart that was thrown in it and is still there gives an `aside`. Starting the detector again stops the previous loop, and after a failed frame the status returns to `ready` (or `no-board`) on the next good frame.

```ts
interface FrameResult {
  boardFound: boolean;
  darts: Array<{ boardX: number; boardY: number; segment: string; confidence: number }>;
  others?: Array<{ boardX: number; boardY: number; segment: string; confidence: number }>; // tips that don't count
}

interface BoardFrameDetector<Frame = unknown> {
  // Frame is the HTMLVideoElement in the browser. Once stopped() says true, the result is dropped; detect may reject.
  detect(frame: Frame, stopped?: () => boolean): Promise<FrameResult>;
  release?(): void; // called at every stop: let go of the last picture
}
```
