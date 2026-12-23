# Privacy

Knurl keeps as little as it needs to run a game. This page describes what Knurl itself stores and logs, wherever it runs, including the public demo at <https://knurl.gerritbergsma.nl>.

## What the server stores

- **Rooms:** the room code, and when the room was created and last used.
- **Games:** the game settings, the player names as they were typed, when the game was played and who won, and for every dart where it landed: the segment and, when known, the position on the board (to 0.1 mm). Scores and stats are worked out from those darts.
- Player names are not accounts: there are no sign-ups, passwords or e-mail addresses. Stats are kept per room.
- A room that nobody has used for 30 days is deleted, together with its games.
- **For a day, and only in memory:** which network address was in which room. It keeps strangers from finding rooms by trying codes without shutting out the people who play there. It is never written to disk, and it is gone when the server restarts.

## What stays on your device

- The camera image is processed on the phone, also by the camera model, which the phone downloads from the same Knurl server. Video is never sent to the server, only the darts it scores.
- The TV's score caller is spoken on the device, with a voice installed on it. It never uses an online voice, so no phrase or player name is sent anywhere to be spoken.
- Knurl sets no cookies. It keeps three settings in the browser's storage: on the TV, whether the score caller is on and whether it calls finishes; on a camera phone, whether it scores by tapping or with the camera model; on a remote, whether it scores dart by dart or by visit totals. The app's own files are cached, so it starts quickly and keeps working offline.
- A camera phone can record a log of what the camera model sees, to find out later why a dart was scored wrong. It is off until you start it. It holds the darts found in each frame, what the phone sent and the score, but no pictures, player names or room code. It stays in the browser's storage on that phone until you delete it, and is never sent to the server: you save it as a file yourself. See [camera log](camera-log.md).
- Knurl loads nothing from other websites: no analytics, no ads, no fonts or scripts from third parties.
- If Knurl is updated while a phone still has darts waiting to be sent, the phone keeps those darts in the tab's session storage, so the page can send them after its reload. They are deleted as soon as the reloaded page has them, and when the tab is closed.

## What Knurl's logs keep

- **Requests:** the method, the path with room codes and player names replaced, and only the network part of the client address (for example `203.0.113.0/24`), never the full address.
- **Errors from browsers:** when a screen fails, the page sends the error message, where in the code it happened, which kind of screen it was (not the room code), the app version and the browser's user agent. No address is logged for these reports.
- On the demo, and with the Compose files in the repository, logs are rotated: old lines are deleted once the log reaches its size limit.

## The server it runs on

The server that hosts Knurl can keep logs of its own, which Knurl does not control. On the public demo at knurl.gerritbergsma.nl, the hosting server's reverse proxy keeps an access log with the full IP address of every request.

## Running Knurl yourself

If you host Knurl yourself, all of this stays on your own server, and you decide what to keep. Check what your own reverse proxy writes to its access log too. In Knurl itself, `ROOM_TTL_DAYS` sets when unused rooms are deleted, and `LOG_CLIENT_ADDRESS` whether the log shows client addresses truncated, not at all, or in full. See [self-hosting](self-hosting.md).

## Questions

Open an issue on [GitHub](https://github.com/Zaybrah/knurl/issues).
