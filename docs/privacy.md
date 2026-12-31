# Privacy

Knurl keeps as little as it needs to run a game. This page describes what Knurl itself stores and logs, wherever it runs, including the public demo at <https://knurl.gerritbergsma.nl>.

## What the server stores

- **Rooms:** the room code, and when the room was created and last used.
- **Games:** the game settings, the player names as they were typed, when the game was played and who won, and for every dart where it landed: the segment and, when known, the position on the board (to 0.1 mm). Scores and stats are worked out from those darts.
- Player names are not accounts: there are no sign-ups, passwords or e-mail addresses. Stats are kept per room.
- A room that nobody has used for 30 days is deleted, together with its games. Training pictures and camera logs are kept apart from rooms; see below.
- **Matches between two homes,** on a server that has them on: the names that both homes gave their board, which room the match belongs to, when it was made, joined and closed, whether the first home is playing in its own room, and when somebody of the other home was last there. For each key it keeps the board and when it was last used, until the match is stopped. The link and the keys of the devices are secret, so of those the server only keeps a code calculated from them, from which nobody can make them. When the first home lets a device in at the other board, the server also keeps what kind of device it is, until somebody at that board says that it's theirs. The room of a match isn't deleted after 30 days, only closed. It stays, with its games and the names in them, until the first home's own room is deleted. The other home can't delete it.
- **For a day, and only in memory:** which network address was in which room. It keeps strangers from finding rooms by trying codes without shutting out the people who play there. It is never written to disk, and it is gone when the server restarts.

## What stays on your device

- The camera image is processed on the phone, also by the camera model that counts the darts and by the one that checks which number is the 20. The phone downloads both from the same Knurl server. **Video is never sent to the server,** only the darts it scores. It can go straight to the TV if someone turns that on, and a phone that was turned on for this also sends still pictures and its camera log; see below.
- The TV's score caller is spoken on the device, with a voice installed on it. It never uses an online voice, so no phrase or player name is sent anywhere to be spoken.
- Knurl sets no cookies. It keeps a few settings in the browser's storage: on the TV, whether the score caller is on and whether it calls finishes; on a camera phone, whether it scores by tapping or with the camera model, and whether someone put the tip about light away; on a remote, whether it scores dart by dart or by visit totals. A phone that was turned on for this also keeps its key, whether saving is on, the pictures and the log it still has to send, and when it last saved pictures of the whole view. It keeps the key after it was turned off, too, until everything it sent is deleted: only to ask whether something is left, and to delete that. While its page is open, a camera phone remembers whether "Show on the TV" is on, and can keep the result of a speed measurement that someone started on it. During the check of the 20 it keeps a note that this is going on. If the browser closes the page then, the note stays, and the phone doesn't do that check any more until someone tries it again, or until the camera model runs in another way. While the camera counts darts it keeps a note that its page is open: since when, what it was doing and how often it had looked. The note goes when you close the page or put it away. If the browser closes the page by itself, the next page puts that in the camera log, and the phone remembers for 12 hours when it happened. When it happens twice in a row, the camera works in a slower way that needs less memory for that time, or until you change it. When one way of running the camera model doesn't start on the phone, it remembers that for 12 hours, so it doesn't try it each time. When someone says which number is the 20, the phone can remember that for 12 hours: where the board was in the picture, what the check found, and when. No picture. After that it isn't used any more, and it's deleted the next time the camera page opens. The app's own files are cached, so it starts quickly and keeps working offline. A camera phone also keeps the two models and what runs them, so it downloads them only once. That takes up to about 87 MB.
- For a match between two homes, on a server that has them on, the browser also keeps the key of its board, at which board it is, and the code of the room where the device came from, to find the way back. On the device where somebody made the link, the link too, to send it again. The key and the link go when the browser hears that the match is over. The codes of the two rooms and the number of the board stay, until you clear the browser's data.
- A camera phone can record a log of what the camera model sees, to find out later why a dart was scored wrong and to improve the camera. It is off until you start it; a phone that was turned on for this records one by itself during games. It holds the darts found in each frame, where the board is in the picture, how large the camera's picture is and can be, how light the board is in it, what the phone sent, and the score. It also holds what people entered or changed in the score and on which kind of screen, but not who did it; whose turn it was, only as a number, and whether that was the computer; how far the board is turned in the picture; how fast the camera model works on that phone; whether the browser closed the page before by itself, and what that page was doing; and the versions of Knurl and of the model. Each line has the exact time. No pictures, player names or room code. It stays in the browser's storage on that phone until you delete it, and you save it as a file yourself. Only a phone that was turned on for this sends its log to the server; see below. See [camera log](camera-log.md).
- Knurl loads nothing from other websites: no analytics, no ads, no fonts or scripts from third parties.
- If Knurl is updated while a phone still has darts waiting to be sent, the phone keeps those darts in the tab's session storage, so the page can send them after its reload. They are deleted as soon as the reloaded page has them, and when the tab is closed.

## The camera on the TV

Someone can turn on "Show on the TV" on a camera phone. It is off until then, and off again when its camera page has been closed.

- **What is shown:** live video of a square around the board, only during a game, and it stops when the phone can't find the board for 10 seconds. No sound. People at the board can be in view.
- **Who can see it:** the people at one screen that shows the score of that room, at the same board. While the phone sends pictures, it says "On TV".
- **Where it goes:** straight from the phone to that screen, not through the Knurl server. That only works when the two can reach each other directly, for example on the same Wi-Fi at home, or through a VPN that connects two homes. To find each other, they exchange their network addresses through the server, which doesn't keep them.
- **The video isn't saved,** not on the phone, not on the TV and not on the server. Training pictures and camera logs are separate; see below.

## Playing from two homes

This only exists on a server whose owner has turned it on. Then "Play from two homes" stands beside "Past games".

Two homes can play together when one sends the other a link. The match then gets a room of its own. In it, each home sees the names of the players, every score, where each dart landed and how sure the camera was, the names of the boards, and which kinds of devices are connected at the other board.

- **No video, sound or pictures** go to the other home, and the other home doesn't get into the first home's own room or see its past games.
- **The room closes** when one of the two stops. The games stay, also with the names and darts of the other home, for as long as the first home's own room exists: that can be years when it is used. They are deleted together with that room, 30 days after it was last used. The other home can't delete them itself. Whoever has the link or the code of the match room can still see them.
- **When a device asks to be at a board,** the server can remember its network address for that match, so that nobody can keep asking after a no. Only in memory: it is never written to disk, and it is gone when the server restarts.

## Training pictures and camera logs

The person who runs a Knurl server can let chosen phones save pictures and camera logs, to test and train the camera model. This is off unless they set a private code. Then it only works on phones that were turned on with that code, or with a link that they made for one phone.

- **What is saved:** during a game, a picture of the board after each dart, when the darts come out, when someone changes the score, and when the board is empty. It shows the board with some wall around it. If the phone can't find the board, it can save the whole middle of the camera's view, with more of the room in it: at most 5 times an hour for each phone.
- **People can get in a picture,** for example an arm, a hand or a face. While a phone saves pictures, its camera page says "Saving pictures". Before it makes the first one, the server tells the other screens in the room, and then the TV says "Camera saves pictures". The server can't check that the TV really shows it: on a bad connection it can come later, or not at all. When the phone notices that it has no connection to the room, it makes no new pictures.
- **The camera log:** during a game, which darts the camera saw and when, where the board was in the picture, how large that picture is, how light the board is in it, what the phone sent, and the score. It also holds what people entered or changed in the score and on which kind of screen, but not who did it; whose turn it was, only as a number, and whether that was the computer; how far the board is turned in the picture; how fast the camera model works on that phone; and the versions of Knurl and of the model. Each line has the exact time. No pictures, player names or room code.
- **With the pictures and logs,** the server keeps the score, what the camera saw, the date and time, and a number for the phone. It keeps no player names, room code, network address or phone name with them. Until 2 days after the last picture or log, it remembers which game they belong to, so that corrections and what is sent later are included.
- **Where they go:** to the Knurl server you play on. Whoever has the private code can look at them, download them and delete them. On knurl.gerritbergsma.nl they are only used to test and train the camera model. What comes from a phone that was turned on with a link is only used for testing, unless its user said that training is fine too. The pictures and logs aren't published; the trained model is. On another server, its owner decides.
- **How long:** until someone deletes them. They are not deleted together with the room.
- **Copies:** the owner of the server can download the pictures and logs, or have them fetched to a computer automatically. When a phone's user deletes everything, or no longer allows training, that holds on the server at once. Copies that are fetched automatically follow the next time that happens. Others only change when the owner does it. Deleting doesn't undo training that was already done: what the camera model has learned stays.
- **What stays after deleting:** of each deleted picture and part of a log the server keeps a fingerprint for a year, so that it can't come back: a short code, calculated from the file. Nobody can make the picture or the log from it, or see what was in it. It also remembers for 2 days that an evening was deleted, so that what is sent later doesn't bring it back. Was the evening downloaded before? Then it remembers the numbers of the phones that were in it, until someone deletes everything from that phone: so a later delete also reaches copies that are fetched automatically. For a year it also remembers which evenings and phones something was deleted from, only by their numbers, for the same reason.
- **Stop or delete:** turn off "Save pictures and camera log" under Camera settings on that phone, or open /training/phone there. You can also delete everything from that phone there. Are you in a picture? Ask the person who runs the server to delete it.
- **A link for one phone** works once and for 48 hours. Until then the server keeps a code calculated from it, from which nobody can make the link.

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
