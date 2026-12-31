import { Banner, Button } from "@knurl/ui";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { doubleTap } from "../computersTurn";
import { answered, asked } from "../training/phone";
import type { Training } from "../training/useTraining";
import { TrainingAbout } from "./TrainingAbout";
import "./training-ask.css";

export type Answer = "yes" | "no";
const SAID: Record<Answer, string> = {
  yes: "This phone saves pictures during games. You can change that under Camera settings.",
  no: "This phone saves no pictures. You can change that under Camera settings.",
};
export const DID_NOT_WORK = "That didn't work, and nothing is saved. Check the connection, and try again.";

/** Whether this phone's pictures may train the camera. `answer`: what was said, which shows for a moment. */
export default function TrainingAsk({
  training,
  answer,
  onAnswer,
}: {
  training: Training;
  answer: Answer | null;
  onAnswer: (answer: Answer) => void;
}) {
  if (answer) return <Said answer={answer} />;
  return <Question training={training} onAnswer={onAnswer} />;
}

function Said({ answer }: { answer: Answer }) {
  const text = useRef<HTMLParagraphElement>(null);
  // The buttons went, and with them the focus.
  useEffect(() => text.current?.focus({ preventScroll: true }), []);
  return (
    <p ref={text} role="status" tabIndex={-1} className="training-ask-said muted" data-testid="pictures-answered">
      {SAID[answer]}
    </p>
  );
}

function Question({ training, onAnswer }: { training: Training; onAnswer: (answer: Answer) => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // It comes by itself, so somebody can be tapping something else there.
  const justCame = useMemo(() => doubleTap(), []);
  useLayoutEffect(() => justCame.begins(), [justCame]);
  useEffect(() => asked(), []);
  const say = (answer: Answer) => {
    if (!justCame.isOver() || busy) return;
    if (answer === "no") {
      answered();
      return onAnswer("no");
    }
    setBusy(true);
    setFailed(false);
    training.sayYes().then(
      () => onAnswer("yes"),
      () => {
        setFailed(true);
        setBusy(false);
      },
    );
  };
  return (
    <section className="ask-pictures stack" aria-labelledby="ask-pictures" data-testid="ask-pictures">
      <h2 id="ask-pictures">May this phone's pictures be used to train the camera?</h2>
      <p>
        During games, this phone then sends still pictures of the board and a log of the scoring to {location.host}. You
        or others can get in a picture. Only say yes if everyone who plays is fine with it.
      </p>
      <p>You can stop and delete them at any time. Knurl works the same either way.</p>
      <TrainingAbout />
      {failed && <Banner tone="bad">{DID_NOT_WORK}</Banner>}
      <div className="ask-pictures__answers">
        <Button disabled={busy} onClick={() => say("yes")}>
          Yes
        </Button>
        <Button disabled={busy} onClick={() => say("no")}>
          No
        </Button>
      </div>
    </section>
  );
}
