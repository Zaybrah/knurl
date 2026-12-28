import type { Role } from "@knurl/protocol";
import { Button } from "@knurl/ui";
import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { askingText, atBoard, deniedText } from "../boardTexts";
import { keepMatchKey, offeredKey } from "../matchKey";
import type { RoomConnection } from "../useRoom";
import { PhoneBar } from "./Bars";

/** Whether that moment has passed. */
function useIsOver(until: number | undefined): boolean {
  const [over, setOver] = useState<number | null>(null);
  useEffect(() => {
    if (until === undefined) return;
    const timer = setTimeout(() => setOver(until), Math.max(0, until - Date.now()));
    return () => clearTimeout(timer);
  }, [until]);
  return until !== undefined && over === until;
}

/** For a device that is in the room of a match without a board. `onWatch`: it can go on without one, to see the score. */
export function BoardChoice({
  code,
  role,
  room,
  onWatch,
}: {
  code: string;
  role: Role;
  room: RoomConnection;
  onWatch?: (() => void) | undefined;
}) {
  const isOver = useIsOver(room.denied?.until);
  const offered = offeredKey(code);
  return (
    <main className="phone">
      <PhoneBar code={code} room={room} />
      <BoardChoiceView
        {...{ role, room, isOver, onWatch }}
        // One that moved along is probably still at home. Whoever has the code or the link is from the other one.
        first={offered ? 1 : 2}
        onChoose={(board) => {
          if (board === 1 && offered) {
            keepMatchKey(code, offered);
            room.rejoin();
          } else room.send({ type: "board.ask", board });
        }}
        onAgain={() => room.send({ type: "board.ask", board: null })}
      />
    </main>
  );
}

export function BoardChoiceView({
  role,
  room,
  isOver,
  first,
  onChoose,
  onAgain,
  onWatch,
}: {
  role: Role;
  room: Pick<RoomConnection, "clientId" | "members" | "boards" | "denied">;
  /** The minute after a no. */
  isOver: boolean;
  first: number;
  onChoose: (board: number) => void;
  onAgain: () => void;
  onWatch?: (() => void) | undefined;
}) {
  /** Somebody goes on after a no: which one it was then. */
  const [goesOn, setGoesOn] = useState<number | null>(null);
  const { denied, boards, members } = room;
  const asks = members.find((m) => m.clientId === room.clientId)?.asks;
  const watch = onWatch && (
    <Button variant="ghost" block onClick={onWatch}>
      Only show the score
    </Button>
  );
  if (asks) {
    const { title, line, goHome } = askingText(room, asks);
    return (
      <>
        <div className="stack" role="status">
          <h1 className="phone-title">{title}</h1>
          <p>{line}</p>
        </div>
        {goHome && (
          <Link href="/" className="k-btn k-btn--block">
            Go to Knurl
          </Link>
        )}
        <Button block onClick={onAgain}>
          Choose again
        </Button>
        {watch}
      </>
    );
  }
  if (denied && goesOn !== denied.times) {
    const { title, line, again } = deniedText(denied, boards, role, isOver);
    return (
      <>
        <div className="stack" role="status">
          <h1 className="phone-title">{title}</h1>
          <p>{line}</p>
        </div>
        {again && isOver && (
          <Button variant="primary" block onClick={() => setGoesOn(denied.times)}>
            Choose a board
          </Button>
        )}
        {!again && (
          <Link href="/" className="k-btn k-btn--block">
            Go to Knurl
          </Link>
        )}
        {watch}
      </>
    );
  }
  const rows = [...(boards ?? [])].filter((b) => b.name !== "").sort((a) => (a.board === first ? -1 : 1));
  return (
    <>
      <h1 className="phone-title">Which board are you at?</h1>
      <p className="muted">
        {role === "scoreboard"
          ? "This screen then belongs to that board."
          : "Darts from this device count for that board."}
      </p>
      <div className="stack">
        {rows.map(({ board, name }) => (
          <button key={board} type="button" className="k-row board-row" onClick={() => onChoose(board)}>
            <span>
              <span className="k-row__title">{name}</span>
              <span className="k-row__meta">{atBoard(members, board)}</span>
            </span>
            <ChevronRight aria-hidden="true" className="muted" />
          </button>
        ))}
      </div>
      {watch}
    </>
  );
}
