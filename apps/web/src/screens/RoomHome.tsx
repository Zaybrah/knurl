import { Camera, ChevronRight, History, Smartphone, Tv } from "lucide-react";
import { Link } from "wouter";
import { useEffect, useState } from "react";
import { JoinQr } from "../components/JoinQr";
import { isComputer } from "../counts/isComputer";
import { atMatch, type AtMatch } from "../matchApi";
import { matchKey } from "../matchKey";
import { gamesPath } from "../routes";

const ROLES = [
  { role: "remote", title: "Remote", meta: "Enter scores by tapping the board.", Icon: Smartphone },
  {
    role: "camera",
    title: "Camera",
    meta: "On a stand by the board. Counts your darts (experimental), or you tap them in.",
    Icon: Camera,
  },
  {
    role: "scoreboard",
    title: "Scoreboard",
    meta: "Shows the scores on this screen. Best on a TV or laptop.",
    Icon: Tv,
  },
] as const;

const WEBCAM = "With a webcam that sees the whole board. Counts your darts (experimental), or you tap them in.";

/** Where a scanned QR code lands: pick what this device does in the room. */
export function RoomHome({ code }: { code: string }) {
  const key = matchKey(code);
  const [at, setAt] = useState<AtMatch | null>(null);
  useEffect(() => {
    let stopped = false;
    // Without an answer it's the page as in any room.
    if (key)
      atMatch(code, key).then(
        (now) => !stopped && setAt(now),
        () => undefined,
      );
    return () => {
      stopped = true;
    };
  }, [code, key]);
  return <RoomHomeView code={code} at={at} matchKey={key} />;
}

/** `at`: where this device is, in the room of a match between two homes. `matchKey`: of that board. */
export function RoomHomeView({
  code,
  at,
  matchKey: key,
}: {
  code: string;
  at: AtMatch | null;
  matchKey?: string | undefined;
}) {
  return (
    <main className="phone">
      <header className="phone-bar">{at ? `Match room ${code} · ${at.names[at.board - 1]}` : `Room ${code}`}</header>
      <h1 className="phone-title">What's this device for?</h1>
      <p className="muted">You can come back here to change it.</p>
      <nav className="stack" aria-label="Roles">
        {ROLES.map(({ role, title, meta, Icon }) => (
          <Link key={role} href={`/r/${code}/${role}`} className="k-row">
            <span className="k-row__icon">
              <Icon aria-hidden="true" />
            </span>
            <span>
              <span className="k-row__title">{title}</span>
              <span className="k-row__meta">{role === "camera" && isComputer() ? WEBCAM : meta}</span>
            </span>
            <ChevronRight aria-hidden="true" className="muted" />
          </Link>
        ))}
      </nav>
      {/* Not on one that may only throw: that can't let anybody in. */}
      {at && !at.guest && key && (
        <section className="stack" aria-label="Another device at your home">
          <p>
            <b>Another device at your home?</b> Scan this with it. On a TV, type {code}.
          </p>
          <JoinQr code={code} matchKey={key} className="room-qr" />
        </section>
      )}
      <Link href={gamesPath(code)} className="k-row">
        <span className="k-row__icon">
          <History aria-hidden="true" />
        </span>
        <span>
          <span className="k-row__title">Past games</span>
          <span className="k-row__meta">Results, stats and heatmaps of the games played in this room.</span>
        </span>
        <ChevronRight aria-hidden="true" className="muted" />
      </Link>
    </main>
  );
}
