import { ChevronLeft } from "lucide-react";
import { Link } from "wouter";

/** What Knurl stores and logs, in plain words. Keep in step with docs/privacy.md. */
export function Privacy() {
  return (
    <main className="phone privacy">
      <Link href="/" className="link-back">
        <ChevronLeft aria-hidden="true" /> Knurl
      </Link>
      <h1 className="phone-title">Privacy</h1>
      <p>
        Knurl keeps as little as it needs to run a game. This is what Knurl itself stores and logs, wherever it runs.
      </p>

      <h2>What the server stores</h2>
      <ul>
        <li>
          <b>Rooms:</b> the room code, and when the room was created and last used.
        </li>
        <li>
          <b>Games:</b> the game settings, the player names as they were typed, when the game was played and who won,
          and for every dart where it landed: the segment and, when known, the position on the board (to 0.1 mm). Scores
          and stats are worked out from those darts.
        </li>
        <li>
          Player names are not accounts: there are no sign-ups, passwords or e-mail addresses. Stats are kept per room.
        </li>
        <li>A room that nobody has used for 30 days is deleted, together with its games.</li>
        <li>
          <b>For a day, and only in memory:</b> which network address was in which room. It keeps strangers from finding
          rooms by trying codes without shutting out the people who play there. It is never written to disk, and it is
          gone when the server restarts.
        </li>
      </ul>

      <h2>What stays on your device</h2>
      <ul>
        <li>
          The camera image is processed on the phone, also by the camera model, which the phone downloads from the same
          Knurl server. Video is never sent to the server, only the darts it scores.
        </li>
        <li>
          The TV's score caller is spoken on the device, with a voice installed on it. It never uses an online voice, so
          no phrase or player name is sent anywhere to be spoken.
        </li>
        <li>
          Knurl sets no cookies. It keeps three settings in the browser's storage: on the TV, whether the score caller
          is on and whether it calls finishes; on a camera phone, whether it scores by tapping or with the camera model;
          on a remote, whether it scores dart by dart or by visit totals. The app's own files are cached, so it starts
          quickly and keeps working offline.
        </li>
        <li>
          A camera phone can record a log of what the camera model sees, to find out later why a dart was scored wrong.
          It is off until you start it. It holds the darts found in each frame, what the phone sent and the score, but
          no pictures, player names or room code. It stays in the browser's storage on that phone until you delete it,
          and is never sent to the server: you save it as a file yourself.
        </li>
        <li>Knurl loads nothing from other websites: no analytics, no ads, no fonts or scripts from third parties.</li>
        <li>
          If Knurl is updated while a phone still has darts waiting to be sent, the phone keeps those darts in the tab's
          session storage, so the page can send them after its reload. They are deleted as soon as the reloaded page has
          them, and when the tab is closed.
        </li>
      </ul>

      <h2>What Knurl's logs keep</h2>
      <ul>
        <li>
          <b>Requests:</b> the method, the path with room codes and player names replaced, and only the network part of
          the client address (for example 203.0.113.0/24), never the full address.
        </li>
        <li>
          <b>Errors from browsers:</b> when a screen fails, the page sends the error message, where in the code it
          happened, which kind of screen it was (not the room code), the app version and the browser's user agent. No
          address is logged for these reports.
        </li>
        <li>
          On the demo, and with the Compose files in the repository, logs are rotated: old lines are deleted once the
          log reaches its size limit.
        </li>
      </ul>

      <h2>The server it runs on</h2>
      <p>
        The server that hosts Knurl can keep logs of its own, which Knurl does not control. On the public demo at
        knurl.gerritbergsma.nl, the hosting server's reverse proxy keeps an access log with the full IP address of every
        request.
      </p>

      <h2>Running Knurl yourself</h2>
      <p>
        If you host Knurl yourself, all of this stays on your own server, and you decide what to keep. Check what your
        own reverse proxy writes to its access log too. See{" "}
        <a href="https://github.com/Zaybrah/knurl/blob/main/docs/self-hosting.md">self-hosting</a>.
      </p>

      <h2>Questions</h2>
      <p>
        Open an issue on <a href="https://github.com/Zaybrah/knurl/issues">GitHub</a>.
      </p>
    </main>
  );
}
