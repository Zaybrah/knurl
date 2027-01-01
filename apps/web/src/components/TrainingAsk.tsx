import { Banner, Button } from "@knurl/ui";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { doubleTap } from "../computersTurn";
import { answered, asked } from "../training/phone";
import type { Training } from "../training/useTraining";
import { toldWith } from "../training/whoSees";
import { whyNot } from "../training/whyNot";
import { TrainingAbout, WhoElse } from "./TrainingAbout";
import "./training-ask.css";

export type Answer = "yes" | "no";
const SAID: Record<Answer, string> = {
  yes: "This phone saves pictures during games. You can change that under Camera settings.",
  no: "This phone saves no pictures. You can change that under Camera settings.",
};

/**
 * Whether this phone's pictures may train the camera. `answer`: what was said, which shows for a moment. `onYes`: how it is
 * with a yes that the server hasn't taken.
 */
export default function TrainingAsk({
  training,
  answer,
  onAnswer,
  onYes,
}: {
  training: Training;
  answer: Answer | null;
  onAnswer: (answer: Answer) => void;
  onYes: (is: "asked" | "failed") => void;
}) {
  if (answer) return <Said answer={answer} />;
  return <Question training={training} onAnswer={onAnswer} onYes={onYes} />;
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

function Question({
  training,
  onAnswer,
  onYes,
}: {
  training: Training;
  onAnswer: (answer: Answer) => void;
  onYes: (is: "asked" | "failed") => void;
}) {
  const { ai } = useSyncExternalStore(training.subscribe, training.current);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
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
    setProblem(null);
    onYes("asked");
    training.sayYes(toldWith(ai)).then(
      () => onAnswer("yes"),
      (e: unknown) => {
        setProblem(whyNot(e));
        setBusy(false);
        onYes("failed");
      },
    );
  };
  return (
    <section className="ask-pictures stack" aria-labelledby="ask-pictures" data-testid="ask-pictures">
      <h2 id="ask-pictures">May this phone's pictures be used to train and test the camera?</h2>
      <p>
        During games, this phone then sends still pictures of the board and a log of the scoring to {location.host}. You
        or others can get in a picture. Only say yes if everyone who plays is fine with it.
      </p>
      <WhoElse ai={ai} />
      <p>You can stop at any time, and delete them from this server. Knurl works the same either way.</p>
      <TrainingAbout ai={ai} />
      {problem && <Banner tone="bad">{problem}</Banner>}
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
