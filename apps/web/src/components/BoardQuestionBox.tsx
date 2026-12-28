import { Button } from "@knurl/ui";
import { useLayoutEffect, useMemo } from "react";
import { answering, questionFor, type BoardQuestion } from "../boardTexts";
import type { RoomConnection } from "../useRoom";

type Answer = "yes" | "no";

/** Null when there is nothing to answer here. */
export function boardQuestion(room: RoomConnection, onTv = false) {
  const question = questionFor(room);
  if (!question) return null;
  // The server says whether it did: somebody else can have been first.
  const takeOut = (id: string) => room.send({ type: "board.guest", guest: id, ours: false });
  return {
    question,
    box: (
      <BoardQuestionBox
        {...{ question, onTv }}
        connected={room.status === "open"}
        onAnswer={(answer) => {
          if (question.is === "ours") {
            if (answer === "yes") room.send({ type: "board.guest", guest: question.id, ours: true });
            else takeOut(question.id);
          } else if (question.is === "join")
            room.send({ type: "board.answer", to: question.to, board: question.board, yes: answer === "yes" });
          else if (answer === "yes") takeOut(question.guest);
          // The first one stays, and that is a no for the other one.
          else room.send({ type: "board.answer", to: question.to, board: 2, yes: false });
        }}
      />
    ),
  };
}

const LABELS: Record<BoardQuestion["is"], [string, string]> = {
  ours: ["It's ours", "Take it out"],
  join: ["Yes", "No"],
  first: ["Take the first one out", "Keep the first one"],
};

export function BoardQuestionBox({
  question,
  onTv,
  connected,
  onAnswer,
}: {
  question: BoardQuestion;
  onTv: boolean;
  connected: boolean;
  onAnswer: (answer: Answer) => void;
}) {
  const [yes, no] = LABELS[question.is];
  const size = onTv ? { className: "tv-btn" } : {};
  const answers = useMemo(() => answering(), []);
  useLayoutEffect(() => answers.shows(question), [answers, question]);
  const press = (answer: Answer) => {
    if (!answers.canAnswer()) return;
    answers.answered();
    onAnswer(answer);
  };
  const isUnsure = question.is === "first" || (question.is === "join" && question.more?.includes("theirs"));
  const unsure =
    isUnsure && `Not sure? Ask them first.${question.is === "join" ? " They'll see that you let it in." : ""}`;
  return (
    <section className={`board-question${onTv ? " is-tv" : ""}`} aria-label="A device at your board" role="status">
      <p>
        <b>{question.text}</b> {question.more}
        {onTv && unsure && <span className="muted"> {unsure}</span>}
      </p>
      {/* People have to read it, so neither of them stands out. */}
      <div className={question.is === "first" ? "stack" : "row"}>
        <Button {...size} disabled={!connected} onClick={() => press("yes")}>
          {yes}
        </Button>
        <Button {...size} disabled={!connected} onClick={() => press("no")}>
          {no}
        </Button>
      </div>
      {!onTv && unsure && <p className="muted">{unsure}</p>}
    </section>
  );
}
