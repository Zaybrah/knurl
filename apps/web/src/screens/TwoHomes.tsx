import type { Role } from "@knurl/protocol";
import { Banner, Button } from "@knurl/ui";
import { ChevronLeft } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation } from "wouter";
import { boardNameFor, MAX_BOARD_NAME } from "../boardName";
import {
  atMatch,
  BETWEEN_GAMES,
  backToMatch,
  isGone,
  isOff,
  lookUntil,
  makeMatch,
  ownMatchAt,
  playAtHome,
  refusal,
  stopMatch,
  takeGuestOut,
  type AtMatch,
  type OwnMatch,
} from "../matchApi";
import {
  forgetMatch,
  homeOf,
  keepBoard,
  keepHome,
  keepLink,
  keepMatchKey,
  keepOwnMatch,
  keptLink,
  matchKey,
  offeredKey,
} from "../matchKey";
import { keptText, tookOutText } from "../boardTexts";
import { MatchesOff } from "../components/MatchesOff";
import { TakeOut } from "../components/TakeOut";
import { arrives, moveFor, wayBack, type Move } from "../moving";
import { recentPlayers, roomGamesUrl, useJson, type GameItem } from "../roomGames";
import { twoHomesPath } from "../routes";

/** What the other home opens. The secret is behind the #, so it never goes to a server or into a log. */
export const matchLink = (room: string, link: string) => `${location.origin}/m/${room}#${link}`;

/** /r/:code/two-homes/:role: in the own room to begin, and in the room of a match to go home or stop. */
export function TwoHomes({ code, role }: { code: string; role: Role }) {
  const key = matchKey(code) ?? offeredKey(code);
  return (
    <main className="phone">
      <Link href={`/r/${code}/${role}`} className="link-back">
        <ChevronLeft aria-hidden="true" /> Back
      </Link>
      <h1 className="phone-title">Play from two homes</h1>
      {key ? <InMatch code={code} role={role} matchKey={key} /> : <InOwnRoom code={code} role={role} />}
    </main>
  );
}

/** What this browser has to know about a match that it made, or made a new link for. */
function keepMade(home: string, { room, key, link }: { room: string; key: string; link: string }): void {
  keepHome(room, home);
  keepMatchKey(room, key);
  keepBoard(room, 1);
  keepLink(room, link);
  keepOwnMatch(room);
}

/** A match of this home can be waiting already, also when another device made it. */
function InOwnRoom({ code, role }: { code: string; role: Role }) {
  const [, navigate] = useLocation();
  const [own, setOwn] = useState<OwnMatch | "none" | "off" | null>(null);
  const [link, setLink] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(
    () =>
      lookUntil(
        () => ownMatchAt(code),
        (now) => {
          setProblem(null);
          // Whoever is typing the name of the board goes on with that.
          setOwn((before) => (before === "none" || now.room === undefined ? "none" : now));
          if (now.room !== undefined) setLink(keptLink(now.room));
        },
        (err) => {
          if (isOff(err)) setOwn("off");
          else if (isGone(err)) setOwn("none");
          else setProblem(refusal(err));
        },
        true,
      ),
    [code],
  );
  if (own === "off") return <MatchesOff />;
  if (own === "none") return <Begin code={code} role={role} />;
  if (!own) return problem ? <Banner tone="bad">{problem}</Banner> : <p className="muted">Loading…</p>;
  const run = (work: Promise<unknown>, then: () => void) =>
    void work.then(then, (err: unknown) => setProblem(refusal(err)));
  return (
    <LinkWaitsView
      other={own.names[1]}
      link={link && matchLink(own.room, link)}
      problem={problem}
      // The server says there where to go, as to every other device.
      onGo={() => run(backToMatch(code), () => navigate(`/r/${code}/${role}`))}
      onNewLink={() =>
        run(
          makeMatch(code, own.names[0], true).then((made) => {
            keepMade(code, made);
            setLink(made.link);
          }),
          () => setProblem(null),
        )
      }
    />
  );
}

/** In the own room, while the match waits. `other`: the name of the other home's board, once somebody has joined. */
export function LinkWaitsView({
  other,
  link,
  problem,
  onGo,
  onNewLink,
}: {
  other: string | null;
  /** The whole address, when this browser knows it. */
  link: string | undefined;
  problem: string | null;
  onGo: () => void;
  onNewLink: () => void;
}) {
  return (
    <div className="stack-lg">
      <p role="status">
        {other ? (
          <b>{other} is in.</b>
        ) : (
          <>
            <b>Your link still waits for the other home.</b> It keeps working while you play here.
          </>
        )}
      </p>
      {problem && <Banner tone="bad">{problem}</Banner>}
      <div className="stack">
        <Button variant="primary" size="lg" block onClick={onGo}>
          {other ? `Play with ${other}` : "Go to the match room"}
        </Button>
        {!other && link && <ShareLink link={link} again />}
      </div>
      {!other && (
        <div className="stack">
          <Button block onClick={onNewLink}>
            Make a new link
          </Button>
          <p className="muted">The old link stops working then.</p>
        </div>
      )}
    </div>
  );
}

function Begin({ code, role }: { code: string; role: Role }) {
  const [, navigate] = useLocation();
  const { load } = useJson<{ games: GameItem[] }>(roomGamesUrl(code));
  const [typed, setTyped] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "busy" | { problem: string }>("idle");
  const name = typed ?? (load.kind === "done" ? boardNameFor(recentPlayers(load.data.games)[0]) : "");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setState("busy");
    makeMatch(code, name.trim()).then(
      (made) => {
        keepMade(code, made);
        navigate(twoHomesPath(made.room, role), { replace: true });
      },
      (err: unknown) => setState({ problem: refusal(err) }),
    );
  };
  return (
    <form className="stack-lg" onSubmit={submit}>
      <p>Play one match, each at your own board. You both need your own phone, and best also a TV or laptop.</p>
      <div className="stack">
        <label className="label" htmlFor="board-name">
          Name of your board
        </label>
        <input
          id="board-name"
          className="input"
          value={name}
          maxLength={MAX_BOARD_NAME}
          onChange={(e) => setTyped(e.target.value)}
        />
      </div>
      <p className="muted">
        The other home can see your names, every score of these games, and whether your devices are connected. No video
        or sound. They don&apos;t get into your own room.
      </p>
      {typeof state === "object" && <Banner tone="bad">{state.problem}</Banner>}
      <div className="stack">
        <Button type="submit" variant="primary" size="lg" block disabled={state === "busy" || name.trim() === ""}>
          Make a link
        </Button>
        <p className="muted">
          Your TV, remotes and camera phones move to a room for this match. You can go back between games.
        </p>
      </div>
    </form>
  );
}

function InMatch({ code, role, matchKey: key }: { code: string; role: Role; matchKey: string }) {
  const [, navigate] = useLocation();
  const [at, setAt] = useState<AtMatch | "off" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [link, setLink] = useState(() => keptLink(code));
  const [said, setSaid] = useState<string | null>(null);
  useEffect(
    () =>
      lookUntil(
        () => atMatch(code, key),
        (now) => {
          setAt(now);
          setProblem(null);
        },
        (err) => (isOff(err) ? setAt("off") : setProblem(refusal(err))),
        true,
      ),
    [code, key],
  );

  const leave = (move: Move | null) => {
    if (move) arrives(move, Date.now());
    navigate(`/r/${move?.room ?? code}/${role}`, { replace: true });
  };
  const run = (work: Promise<unknown>, then: () => void) =>
    void work.then(then, (err: unknown) => setProblem(refusal(err)));
  if (at === "off") return <MatchesOff />;
  if (!at) return problem ? <Banner tone="bad">{problem}</Banner> : <p className="muted">Loading…</p>;
  const home = homeOf(code);
  return (
    <InMatchView
      {...{ at, problem, role, link: link && matchLink(code, link), canMakeLink: home !== undefined }}
      onNewLink={() =>
        run(
          makeMatch(home!, at.names[0]).then((made) => {
            keepLink(code, made.link);
            setLink(made.link);
          }),
          () => setProblem(null),
        )
      }
      onSetUp={() => navigate(`/r/${code}/${role === "scoreboard" ? "scoreboard" : "remote"}`)}
      onOut={() => {
        const boards = [{ board: 2, name: at.names[1]! }];
        const { id, role: itsRole } = at.letIn!;
        const { letIn: _, ...rest } = at;
        run(
          takeGuestOut(code, key, id).then(({ is }) =>
            setSaid(
              is === "out" ? tookOutText(itsRole, boards, at.board) : keptText(is === "theirs", boards, at.board),
            ),
          ),
          () => setAt(rest),
        );
      }}
      said={said}
      onHome={() => run(playAtHome(code, key), () => leave(moveFor({}, code, role, false)))}
      onStop={() => {
        const question =
          at.board === 1
            ? "Stop playing from two homes? The match room closes for both homes, and your devices go back to your own room."
            : "Stop playing from two homes? The match room closes for both homes. To play again you need a new link.";
        if (!confirm(question)) return;
        run(stopMatch(code, key), () => {
          forgetMatch(code);
          leave(wayBack(code));
        });
      }}
    />
  );
}

/** With the link behind it in most apps. */
export const INVITATION = "Play darts with me, each at our own board. Open this on your phone:";

/** `again`: they are in already, so it isn't what this page is for. */
function ShareLink({ link, again = false }: { link: string; again?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="row">
      <Button
        variant={again ? "secondary" : "primary"}
        onClick={() => {
          // Without the permission the link can still be selected in its field.
          void navigator.clipboard?.writeText(link).then(
            () => setCopied(true),
            () => undefined,
          );
        }}
      >
        {copied ? "Copied" : "Copy link"}
      </Button>
      {typeof navigator !== "undefined" && "share" in navigator && (
        <Button onClick={() => void navigator.share({ text: INVITATION, url: link }).catch(() => undefined)}>
          Share
        </Button>
      )}
    </div>
  );
}

/** What the page says in the room of a match. `link`: the whole address, when this browser knows it. */
export function InMatchView({
  at: { board, names, playing, guest, letIn },
  problem,
  role,
  said,
  onOut,
  link,
  canMakeLink,
  onNewLink,
  onSetUp,
  onHome,
  onStop,
}: {
  at: AtMatch;
  problem: string | null;
  role: Role;
  /** What somebody just did here. */
  said: string | null;
  onOut: () => void;
  link: string | undefined;
  /** It came from the own room, so it can make another link there. */
  canMakeLink: boolean;
  onNewLink: () => void;
  onSetUp: () => void;
  onHome: () => void;
  onStop: () => void;
}) {
  const other = names[board === 1 ? 1 : 0];
  if (guest && role === "scoreboard")
    return (
      <p>
        <b>This TV only shows the score here.</b> {names[0]} let it in. To use everything on it, say on another device
        at your board that it&apos;s yours.
      </p>
    );
  if (guest)
    return (
      <p>
        <b>This phone can only enter darts here.</b> {names[0]} let it in. For everything else, scan the QR code on the
        TV at your board. No TV there? Then play a new match with a new link.
      </p>
    );
  return (
    <div className="stack-lg">
      {other ? (
        <section className="stack">
          <p role="status">
            <b>{other} is in.</b> You can set up a game.
          </p>
          <Button variant="primary" size="lg" block onClick={onSetUp}>
            Set up a game
          </Button>
        </section>
      ) : link ? (
        <section className="stack">
          <p>
            <b>Send this link to the other home.</b> They open it on a phone, or on the TV or laptop there.
          </p>
          <input className="input" aria-label="Link for the other home" readOnly value={link} />
          <ShareLink link={link} />
          <p className="muted" role="status">
            Waiting for the other home…
          </p>
        </section>
      ) : (
        <section className="stack">
          <p>The link for the other home is on the device where somebody made it.</p>
          {canMakeLink && (
            <>
              <Button onClick={onNewLink}>Make a new link</Button>
              <p className="muted">The old link stops working then.</p>
            </>
          )}
        </section>
      )}
      {problem && <Banner tone="bad">{problem}</Banner>}
      {said && <Banner tone="info">{said}</Banner>}
      {letIn && board === 1 && other && <TakeOut key={letIn.id} role={letIn.role} name={other} onOut={onOut} />}
      <section className="stack">
        {board === 1 && (
          <>
            <Button block disabled={playing} onClick={onHome}>
              Play at home again
            </Button>
            <p className="muted">Your devices go back to your own room. You can come back later.</p>
          </>
        )}
        <Button block disabled={playing} onClick={onStop}>
          Stop playing from two homes
        </Button>
        {playing && <p className="muted">{BETWEEN_GAMES}</p>}
        {other && link && board === 1 && (
          <>
            <p className="muted">Did they lose the link? Send it again. They need it to find the games later.</p>
            <ShareLink link={link} again />
          </>
        )}
      </section>
    </div>
  );
}
