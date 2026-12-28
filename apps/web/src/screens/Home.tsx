import { Board, Button } from "@knurl/ui";
import { useState } from "react";
import { Link, useLocation } from "wouter";
import { createRoom } from "../api";
import { DARTS_RIGHT, TURNS_WRONG } from "../howGood";

export function Home() {
  const [, navigate] = useLocation();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      navigate(`/r/${await createRoom()}/scoreboard`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div className="landing">
      <nav className="landing-nav" aria-label="Main">
        <span className="wordmark">Knurl</span>
        <a href="https://github.com/Zaybrah/knurl">Source on GitHub</a>
      </nav>
      <main>
        <section className="landing-hero">
          <div>
            <h1>Darts scoring with the phone you already own.</h1>
            <p className="landing-lead">
              Put the scoreboard on your TV or laptop, scan the code with your phone and score by tapping where each
              dart landed. Free, open source and yours to host.
            </p>
            <div className="landing-actions">
              <Button variant="primary" size="lg" onClick={() => void create()} disabled={busy}>
                Create a room
              </Button>
              <Link href="/join" className="k-btn k-btn--ghost k-btn--lg">
                Join a room
              </Link>
            </div>
            {error && (
              <p role="alert" className="brass" style={{ marginTop: "var(--k-space-4)", color: "var(--k-bad)" }}>
                {error}
              </p>
            )}
          </div>
          <Board label="A dartboard" />
        </section>
        <section className="landing-section" aria-label="How it works">
          <div>
            <h2>Every screen has a job</h2>
            <p>The TV shows the scores. Your phone is the remote. Everyone joins the same room with a QR code.</p>
          </div>
          <div>
            <h2>Tap where it landed</h2>
            <p>Tap the board on your phone for each dart. Tapped the wrong spot? Tap the dart, then the right spot.</p>
          </div>
          <div>
            <h2>
              Camera scoring <span className="tag">Experimental</span>
            </h2>
            <p>
              If this server has the camera model, your phone can watch the board and score each dart. You can try it,
              but don't rely on it yet: check every turn. On photos of one board it wasn't trained on, it got{" "}
              {DARTS_RIGHT} darts right, but it made a mistake in {TURNS_WRONG}. On your board or in a game it can do
              worse. Tapping always works.
            </p>
          </div>
        </section>
        <section className="landing-section" aria-label="Features">
          <div>
            <h2>X01 and Cricket</h2>
            <p>301, 501 and 701 with double, master or straight out; Cricket standard or cut-throat; 1 to 6 players.</p>
          </div>
          <div>
            <h2>Stats that show their basis</h2>
            <p>
              3-dart average, first 9, checkout rate with the tries behind it, and a heatmap of where your darts land.
            </p>
          </div>
          <div>
            <h2>Open, and yours to host</h2>
            <p>
              AGPL licensed. Run it at home with one <code>docker compose up</code>; local play works without the
              internet.
            </p>
          </div>
        </section>
      </main>
      <footer className="landing-foot">
        Knurl is open source under the AGPL-3.0. The grip on a tungsten barrel, and a darts scorer.{" "}
        <Link href="/privacy">Privacy</Link>
        {" · "}
        <a href="https://github.com/Zaybrah/knurl/blob/main/docs/model-credits.md">Credits of the camera models</a>
      </footer>
    </div>
  );
}
