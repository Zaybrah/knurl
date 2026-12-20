import { Camera, ChevronRight, History, Smartphone, Tv } from "lucide-react";
import { Link } from "wouter";
import { gamesPath } from "../routes";

const ROLES = [
  { role: "remote", title: "Remote", meta: "Enter scores by tapping the board.", Icon: Smartphone },
  {
    role: "camera",
    title: "Camera",
    meta: "Sits by the board and reports darts. Tap scoring for now; automatic scoring is experimental.",
    Icon: Camera,
  },
  {
    role: "scoreboard",
    title: "Scoreboard",
    meta: "Shows the scores on this screen. Best on a TV or laptop.",
    Icon: Tv,
  },
] as const;

/** Where a scanned QR code lands: pick what this device does in the room. */
export function RoomHome({ code }: { code: string }) {
  return (
    <main className="phone">
      <header className="phone-bar">Room {code}</header>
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
              <span className="k-row__meta">{meta}</span>
            </span>
            <ChevronRight aria-hidden="true" className="muted" />
          </Link>
        ))}
      </nav>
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
