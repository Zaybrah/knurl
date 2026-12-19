import { Link } from "wouter";

/** Where a scanned QR code lands: pick what this device does in the room. */
export function RoomHome({ code }: { code: string }) {
  return (
    <main className="room-home">
      <h1>Room {code}</h1>
      <p>What should this device do?</p>
      <nav className="roles">
        <Link href={`/r/${code}/remote`} className="role">
          <strong>Remote</strong>
          <span>Tap the board to score, correct darts</span>
        </Link>
        <Link href={`/r/${code}/scoreboard`} className="role">
          <strong>Scoreboard</strong>
          <span>Show scores on a TV or laptop</span>
        </Link>
        <Link href={`/r/${code}/camera`} className="role">
          <strong>Camera</strong>
          <span>Report darts from by the board (tap scoring for now; automatic scoring is experimental)</span>
        </Link>
      </nav>
    </main>
  );
}
