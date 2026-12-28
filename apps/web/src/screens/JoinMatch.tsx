import { Banner, Button } from "@knurl/ui";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { MAX_BOARD_NAME } from "../boardName";
import { MatchesOff } from "../components/MatchesOff";
import { isGone, isOff, joinMatch, lookAtMatch, lookUntil, refusal, type LookedAt } from "../matchApi";
import { CopyLink } from "../components/CopyLink";
import { isInsideApp } from "../insideApp";
import { keepBoard, keepMatchKey, keptLink, matchKey, ownMatch } from "../matchKey";
import { gamesPath } from "../routes";
import { matchLink } from "./TwoHomes";

type Found =
  | { is: "looking" }
  | { is: "gone" }
  | { is: "off" }
  | { is: "problem"; text: string }
  | { is: "match"; match: LookedAt };

/** /m/:room#link: what the other home opens. The link stays the way in, and to the games once it is over. */
export function JoinMatch({ room }: { room: string }) {
  const [, navigate] = useLocation();
  const [link] = useState(() => location.hash.slice(1));
  const [found, setFound] = useState<Found>({ is: "looking" });
  const [state, setState] = useState<"idle" | "joining" | { problem: string }>("idle");
  useEffect(
    () =>
      lookUntil(
        () => lookAtMatch(room, link),
        (match) => {
          // This device is in it already, or somebody at a board has to say that it may.
          if (!match.closed && (match.joined || matchKey(room))) navigate(`/r/${room}`, { replace: true });
          else setFound({ is: "match", match });
        },
        (e) => setFound(isGone(e) ? { is: "gone" } : isOff(e) ? { is: "off" } : { is: "problem", text: refusal(e) }),
      ),
    [room, link, navigate],
  );

  /** The match that this home made itself, as long as nobody has joined that one. */
  const [leaves, setLeaves] = useState<{ room: string; key: string } | undefined>();
  useEffect(() => {
    const own = ownMatch();
    const [key, itsLink] = own && own !== room ? [matchKey(own), keptLink(own)] : [];
    if (!own || !key || !itsLink) return;
    let stopped = false;
    lookAtMatch(own, itsLink).then(
      ({ joined, closed }) => !stopped && !joined && !closed && setLeaves({ room: own, key }),
      () => undefined,
    );
    return () => {
      stopped = true;
    };
  }, [room]);
  return (
    <JoinMatchView
      {...{ room, found, state, leavesOwn: leaves !== undefined }}
      link={matchLink(room, link)}
      isInApp={isInsideApp(navigator.userAgent)}
      onJoin={(name) => {
        setState("joining");
        joinMatch(room, link, name, leaves).then(
          ({ key }) => {
            keepMatchKey(room, key);
            keepBoard(room, 2);
            navigate(`/r/${room}`);
          },
          (e: unknown) => setState({ problem: refusal(e) }),
        );
      }}
    />
  );
}

export function JoinMatchView({
  room,
  found,
  state,
  leavesOwn,
  link,
  isInApp,
  onJoin,
}: {
  room: string;
  found: Found;
  state: "idle" | "joining" | { problem: string };
  /** This home has made a link itself, and nobody has joined that one. */
  leavesOwn: boolean;
  /** The whole address of this page. */
  link: string;
  /** The key of a board stays in the browser where somebody joins, and one inside another app is a browser of its own. */
  isInApp: boolean;
  onJoin: (name: string) => void;
}) {
  const [name, setName] = useState("");
  const page = (title: string, more: ReactNode) => (
    <main className="phone">
      <h1 className="phone-title">{title}</h1>
      {more}
    </main>
  );
  if (found.is === "looking") return page("Play from two homes", <p className="muted">Loading…</p>);
  if (found.is === "off") return page("Play from two homes", <MatchesOff />);
  if (found.is === "problem")
    return page(
      "Play from two homes",
      <>
        <Banner tone="bad">{found.text}</Banner>
        <p className="muted">This page also tries again by itself.</p>
      </>,
    );
  if (found.is === "gone") return page("This link doesn't work any more", <p>Ask for a new one.</p>);
  if (found.match.closed) return <MatchOver room={room} />;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onJoin(name.trim());
  };
  return page(
    `Play with ${found.match.name}`,
    <form className="stack-lg" onSubmit={submit}>
      <p>You play one match, each at your own board. You enter your own darts, and you see theirs on your screen.</p>
      <div className="stack">
        <label className="label" htmlFor="board-name">
          Name of your board
        </label>
        <input
          id="board-name"
          className="input"
          value={name}
          maxLength={MAX_BOARD_NAME}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <p className="muted">
        They can see your names, every score, and whether your devices are connected. These games also show in their own
        room. No video or sound.
      </p>
      <p>
        <b>Keep this link.</b> It&apos;s the only way for you to find these games again later.
      </p>
      {isInApp ? (
        <Banner tone="bad">
          This page is open inside another app, such as WhatsApp. Copy the link, and open it in the browser you play in.
        </Banner>
      ) : (
        <p>
          <b>Use the browser you play in,</b> such as Safari or Chrome. Did you open this from WhatsApp or another app?
          Then copy the link and open it in that browser.
        </p>
      )}
      <CopyLink url={link} primary={isInApp} />
      {typeof state === "object" && <Banner tone="bad">{state.problem}</Banner>}
      <div className="stack">
        {leavesOwn && <p>Your own link stops working when you join.</p>}
        <Button
          type="submit"
          variant={isInApp ? "secondary" : "primary"}
          size="lg"
          block
          disabled={state === "joining" || name.trim() === ""}
        >
          Join
        </Button>
        <Link href="/" className="k-btn k-btn--block">
          No, thanks
        </Link>
      </div>
    </form>,
  );
}

/** For the home that joined, once somebody has stopped the match. */
export function MatchOver({ room }: { room: string }) {
  return (
    <main className="phone" data-testid="room-unavailable" data-reason="match-over">
      <h1 className="phone-title">The match room is closed.</h1>
      <p>To play together again, ask for a new link. With the old link you can still see the games.</p>
      <Link href={gamesPath(room)} className="k-btn k-btn--primary k-btn--block">
        See the games
      </Link>
      <Link href="/" className="k-btn k-btn--block">
        Go to Knurl
      </Link>
    </main>
  );
}
