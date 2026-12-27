import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { NotFound } from "../components/NotFound";
import { legacyStatsName, statsName, statsPath } from "../routes";
import { hasStats, Stats } from "./Stats";

/**
 * /r/:code/stats/:id. An id that is not a valid player id may be a link from before player ids
 * (/r/CODE/stats/Ann): if that name has stats in the room, move to its id; otherwise the player is unknown.
 */
export function StatsRoute({ code }: { code: string }) {
  const name = statsName();
  if (name !== null) return <Stats code={code} name={name} />;
  const legacy = legacyStatsName();
  if (legacy === null) return <PlayerNotFound code={code} />;
  return <LegacyStatsLink key={legacy} code={code} name={legacy} />;
}

function PlayerNotFound({ code }: { code: string }) {
  return <NotFound title="Player not found" back={{ href: `/r/${code}/scoreboard`, label: `Back to room ${code}` }} />;
}

function LegacyStatsLink({ code, name }: { code: string; name: string }) {
  const [, navigate] = useLocation();
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/rooms/${encodeURIComponent(code)}/players/${encodeURIComponent(name)}/stats`)
      .then((res) => (res.ok ? (res.json() as Promise<Parameters<typeof hasStats>[0]>) : null))
      .then(
        (s) => {
          if (cancelled) return;
          if (s && hasStats(s)) navigate(statsPath(code, name), { replace: true });
          else setMissing(true);
        },
        () => !cancelled && setMissing(true),
      );
    return () => {
      cancelled = true;
    };
  }, [code, name, navigate]);
  return missing ? <PlayerNotFound code={code} /> : <main className="phone" aria-busy="true" />;
}
