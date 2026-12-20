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
      <p>Knurl keeps as little as it needs to run a game. This is what the server stores, on this site too.</p>

      <h2>What the server stores</h2>
      <ul>
        <li>
          <b>Rooms:</b> the room code, and when the room was created and last used.
        </li>
        <li>
          <b>Games:</b> the game settings, the player names as they were typed, and for every dart where it landed: the
          segment and, when known, the position on the board (to 0.1 mm). Scores and stats are worked out from those
          darts.
        </li>
        <li>
          Player names are not accounts: there are no sign-ups, passwords or e-mail addresses. Stats are kept per room.
        </li>
        <li>A room that nobody has used for 30 days is deleted, together with its games.</li>
      </ul>

      <h2>What stays on your device</h2>
      <ul>
        <li>
          The camera image is processed on the phone. Video is never sent to the server, only the darts it scores.
        </li>
        <li>
          Knurl sets no cookies and keeps nothing in the browser's storage. The app's own files are cached, so it starts
          quickly and keeps working offline.
        </li>
        <li>Knurl loads nothing from other websites: no analytics, no ads, no fonts or scripts from third parties.</li>
      </ul>

      <h2>What the logs keep</h2>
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
        <li>Logs are rotated: old lines are deleted once the log reaches its size limit.</li>
      </ul>

      <h2>Running Knurl yourself</h2>
      <p>
        If you host Knurl yourself, all of this stays on your own server, and you decide what to keep. See{" "}
        <a href="https://github.com/Zaybrah/knurl/blob/main/docs/self-hosting.md">self-hosting</a>.
      </p>

      <h2>Questions</h2>
      <p>
        Open an issue on <a href="https://github.com/Zaybrah/knurl/issues">GitHub</a>.
      </p>
    </main>
  );
}
