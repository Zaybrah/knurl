# Camera log

A phone that scores with the [camera model](self-hosting.md#camera-model-experimental) can record what the model saw. It is meant for testing: with it you can find out afterwards why a dart was missed, scored wrong or counted twice.

## Recording one

1. On the camera page, choose **Try the camera**.
2. Open **Camera settings**, then **Camera log**, and press **Start recording**. The page shows "Recording log" next to Camera settings, also when those are closed. With the phone on its side it is at the top.
3. Play. Correct wrong darts on a remote: the log then also holds what they should have been.
4. Press **Save log as a file**, and share the file if you want to. **Delete log** removes it from the phone.

With several phones, record on each of them and save each file.

- **It is off** until you start it, and **Stop recording** turns it off again. It goes on after a reload of the page, and a new tab starts without it.
- **It stays on the phone** until you save it as a file. It isn't sent to the Knurl server or anywhere else.
- **It has no pictures, player names or room code,** and no ids with which someone could look them up: games and commands are only numbered.
- **It keeps at most 20 MB,** about 2 to 4 hours. After that, new parts replace the oldest ones, and the page says so ("Recording (full)").
- **If the phone can't store it,** for example because its storage is full, recording stops and the page says "Log stopped". It says the same when the phone's storage doesn't respond for 10 seconds; if it responds later, recording goes on by itself. Scoring goes on either way.

## The file

One JSON object per line. `t` is the phone's clock in milliseconds since 1970. Positions are in mm from the bull, `y` downwards, as in the [protocol](protocol.md).

| `type`    | What happened                                         | Fields                                                                                                                                                                                                                                                                                                                                              |
| --------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start`   | Recording started, or the page reloaded               | `format` (2), `version` of Knurl, `model` file                                                                                                                                                                                                                                                                                                      |
| `camera`  | The camera's picture and the model                    | `width`, `height`, `backend`: what runs the model, `webgpu` or `wasm` (slower)                                                                                                                                                                                                                                                                      |
| `board`   | Where the board is in the picture, when it has moved  | `points`: the outer edge of the double ring in pixels of the picture, as `[x, y]`, at the wires between 5 and 20, 17 and 3, 8 and 11, and 13 and 6. Written when one of them has moved by more than 1% of the picture's shorter side. With this you can work out from where the phone looks at the board                                            |
| `frame`   | The model looked at a frame                           | `ms` it took, `board` (found or not), `tips`: a list of `[x, y, segment, confidence]`, and `others` in the same form: at most five tips that don't count, because the model isn't sure enough (from 0.1) or because there are more than ten                                                                                                         |
| `saw`     | What the camera made of it, also when nothing is sent | `what`: `dart` (with `segment` and `confidence`), `takeout`, or `unsure`: whether it doesn't know if the darts are out, so that the turn stays (`goneFor`: ms since it last saw them). A `takeout` with `covered` came after somebody was in front of the board, for darts that were hard to see. `counts`: false while it waits for an empty board |
| `sent`    | The phone sent a dart or a takeout                    | `what` (`throw` or `takeout`), `op` (a number), `dart`, `source` (`manual` for a tap), `visit` and `nth` (the camera's own count: `view.visit` and `view.dart`), `seq` (the last `state` it had when it saw this), `turn` and `darts` it expected                                                                                                   |
| `answer`  | The server's `ack`                                    | `op`, `result`                                                                                                                                                                                                                                                                                                                                      |
| `refused` | The server's `error`                                  | `op`, `code`                                                                                                                                                                                                                                                                                                                                        |
| `state`   | The game changed, by anyone                           | `seq`, `game` (a number), `turn`, `player` (0 for the first), `darts` in the turn, `cause` (the command) and `by` (the role that sent it), `fourthDart` (see below), `dartsOut` (the turn of which people were asked whether the darts are out)                                                                                                     |
| `stop`    | Recording stopped                                     |                                                                                                                                                                                                                                                                                                                                                     |

Games and commands are numbered from 1, and again from 1 after each `start`. A dart that is sent again after a lost connection has a second `sent` with the same `op`. A `cause` with an `op` came from this phone; one without came from another phone or the TV. A `source` of `other` is a detector that isn't Knurl's.

**How often people were asked to check the darts:** count the different `turn` numbers in `fourthDart` for each `game`. The screens ask it when the cameras saw a fourth dart in that turn. A `state` after it with a `cause` of `correct` and that same `turn` means that someone changed a dart then.

**Lining up two phones:** their clocks differ. Everyone in the room gets the same `state` messages, so compare the `t` of the same `seq` in both files. `seq` starts again when the server restarts.
