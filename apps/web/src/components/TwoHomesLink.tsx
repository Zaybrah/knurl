import type { Role } from "@knurl/protocol";
import { Banner, Button } from "@knurl/ui";
import { useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { doubleTap } from "../computersTurn";
import { backToMatch, refusal } from "../matchApi";
import { twoHomesPath } from "../routes";
import type { RoomConnection } from "../useRoom";

/** Goes to the match that waits. The server then says to every device here where to go, and to this one too. */
function usePlayWith(code: string, name: string): { text: string; go: () => void } {
  const [problem, setProblem] = useState<string | null>(null);
  return {
    text: problem ?? `Play with ${name}`,
    go: () => void backToMatch(code).catch((e: unknown) => setProblem(refusal(e))),
  };
}

/** The same for a button that comes up by itself: a tap in its first moment was meant for what stood there. */
function useNewPlayWith(code: string, name: string): { text: string; go: () => void } {
  const { text, go } = usePlayWith(code, name);
  const tap = useMemo(() => doubleTap(), []);
  // Before it's drawn: an ordinary effect comes after that, and a tap in between would count.
  useLayoutEffect(() => tap.begins(), [tap]);
  return { text, go: () => tap.isOver() && go() };
}

/** Beside "Past games". Nothing on a server without such matches, or on a device that isn't at a board of one. */
export function TwoHomesLink({
  code,
  role,
  room: { twoHomes, waiting, boards, board },
  className = "",
}: {
  code: string;
  role: Role;
  room: Pick<RoomConnection, "twoHomes" | "waiting" | "boards" | "board">;
  className?: string;
}) {
  if (!twoHomes || (boards && board === undefined)) return null;
  if (waiting?.name !== undefined) return <GoLink code={code} name={waiting.name} className={className} />;
  return (
    <Link href={twoHomesPath(code, role)} className={`link-more ${className}`}>
      {waiting ? "Your link for the other home" : "Play from two homes"}
    </Link>
  );
}

function GoLink({ code, name, className }: { code: string; name: string; className: string }) {
  const { text, go } = usePlayWith(code, name);
  return (
    <button type="button" className={`link-more ${className}`} onClick={go}>
      {text}
    </button>
  );
}

/** On the TV, beside the other ways to go on after a game. */
export function PlayWith({ code, name }: { code: string; name: string }) {
  const { text, go } = useNewPlayWith(code, name);
  return (
    <Button variant="ghost" className="tv-btn" onClick={go}>
      {text}
    </Button>
  );
}

/** What the first home reads while it plays in its own room. On a remote with the way there, on a TV that is below it. */
export const isInText = (name: string): ReactNode => <b>{name} is in and waits for you.</b>;
export function IsIn({ code, name }: { code: string; name: string }) {
  const { text, go } = useNewPlayWith(code, name);
  return (
    <Banner tone="info" className="with-button">
      {isInText(name)}
      <Button variant="ghost" block onClick={go}>
        {text}
      </Button>
    </Banner>
  );
}
