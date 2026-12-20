# Privacy

Knurl keeps as little as it needs to run a game. This page describes what the software stores, and so what the public demo at <https://knurl.gerritbergsma.nl> stores.

## What the server stores

- **Rooms:** the room code, and when the room was created and last used.
- **Games:** the game settings, the player names as they were typed, and for every dart where it landed: the segment and, when known, the position on the board (to 0.1 mm). Scores and stats are worked out from those darts.
- Player names are not accounts: there are no sign-ups, passwords or e-mail addresses. Stats are kept per room.
- A room that nobody has used for 30 days is deleted, together with its games.

## What stays on your device

- The camera image is processed on the phone. Video is never sent to the server, only the darts it scores.
- Knurl sets no cookies and keeps nothing in the browser's storage. The app's own files are cached, so it starts quickly and keeps working offline.
- Knurl loads nothing from other websites: no analytics, no ads, no fonts or scripts from third parties.

## What the logs keep

- **Requests:** the method, the path with room codes and player names replaced, and only the network part of the client address (for example `203.0.113.0/24`), never the full address.
- **Errors from browsers:** when a screen fails, the page sends the error message, where in the code it happened, which kind of screen it was (not the room code), the app version and the browser's user agent. No address is logged for these reports.
- Logs are rotated: old lines are deleted once the log reaches its size limit.

## Running Knurl yourself

If you host Knurl yourself, all of this stays on your own server, and you decide what to keep: `ROOM_TTL_DAYS` sets when unused rooms are deleted, and `LOG_CLIENT_ADDRESS` whether the log shows client addresses truncated, not at all, or in full. See [self-hosting](self-hosting.md).

## Questions

Open an issue on [GitHub](https://github.com/Zaybrah/knurl/issues).
