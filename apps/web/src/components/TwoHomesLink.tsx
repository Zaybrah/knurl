import type { Role } from "@knurl/protocol";
import { useState } from "react";
import { Link } from "wouter";
import { backToMatch, refusal } from "../matchApi";
import { twoHomesPath } from "../routes";
import type { RoomConnection } from "../useRoom";

/** Beside "Past games". Nothing on a server without such matches, or on a device that isn't at a board of one. */
export function TwoHomesLink({
  code,
  role,
  room: { twoHomes, boards, board },
  className = "",
}: {
  code: string;
  role: Role;
  room: Pick<RoomConnection, "twoHomes" | "boards" | "board">;
  className?: string;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  if (!twoHomes || (boards && board === undefined)) return null;
  if (twoHomes.waits === undefined)
    return (
      <Link href={twoHomesPath(code, role)} className={`link-more ${className}`}>
        Play from two homes
      </Link>
    );
  return (
    <button
      type="button"
      className={`link-more ${className}`}
      // The server then says to every device here where to go, and to this one too.
      onClick={() => void backToMatch(code).catch((e: unknown) => setProblem(refusal(e)))}
    >
      {problem ?? `Play with ${twoHomes.waits}`}
    </button>
  );
}
