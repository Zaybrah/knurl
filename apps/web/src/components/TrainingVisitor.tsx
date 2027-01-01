import { Button } from "@knurl/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Link } from "wouter";
import { answered, offKey } from "../training/phone";
import type { Training, TrainingState } from "../training/useTraining";
import { toldWith } from "../training/whoSees";
import { whyNot } from "../training/whyNot";
import { TrainingAbout } from "./TrainingAbout";
import { deleteQuestion, logText, progressText, Said } from "./TrainingPanel";
import "./training-ask.css";
import "./training-panel.css";

/** What is wrong, or why nothing is saved, as a visitor needs it. Scoring never stops for it. */
function visitorsProblem(s: TrainingState & { trouble: Exclude<TrainingState["trouble"], "removed"> }): string[] {
  if (s.closedTwice)
    return ["", "Paused: this page closed by itself twice, so this phone saves no pictures now. Scoring goes on."];
  if (s.trouble === "no-room") return ["", "Stopped: this server has no room for more pictures now. Scoring goes on."];
  if (s.trouble === "enough") return ["", "That's enough pictures for today. Scoring goes on."];
  return progressText(s);
}

/** The switch of a phone that isn't the owner's. Turning it on for the first time is a yes. */
export default function TrainingVisitor({ training, tapping }: { training: Training; tapping: boolean }) {
  const state = useSyncExternalStore(training.subscribe, training.current);
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  /** Somebody turned it on for the first time, and the server hasn't answered yet. */
  const [turningOn, setTurningOn] = useState(false);
  const { known, trouble, waiting, logsWaiting, sent, logUntil, ai } = state;
  const others =
    ai === null
      ? "The owner of this server can show them to others, such as an AI service."
      : `An AI service looks at them too: they also go to ${ai}.`;
  useEffect(() => {
    training.control("shown");
    return () => training.control("gone");
  }, [training]);
  const during = async (work: () => Promise<void>) => {
    setBusy(true);
    setSaid(null);
    await work().finally(() => setBusy(false));
  };
  const turn = (on: boolean) =>
    during(async () => {
      answered();
      if (known) return training.turn(on);
      setTurningOn(true);
      await training.sayYes(toldWith(ai)).catch((e: unknown) => {
        setSaid({ text: whyNot(e), bad: true });
      });
      setTurningOn(false);
    });
  const remove = () =>
    during(async () => {
      const count = await training.count().catch(() => null);
      if (!confirm(deleteQuestion(count, true, ai))) return;
      const done = await training.deleteAll();
      setSaid(
        done === "done"
          ? { text: training.current().saving ? "Deleted. New ones will still be saved." : "Deleted.", bad: false }
          : {
              text:
                done === "too-many"
                  ? "They're still on the server: this phone asked too often. Try again in a minute."
                  : "The waiting pictures and logs are deleted. The ones on the server aren't: there's no connection. Try again.",
              bad: true,
            },
      );
    });
  const label = (text: string) => ({
    className: "training-panel stack",
    "aria-label": text,
    "data-testid": "training-panel",
  });
  const toPage = (
    <Link href="/training/phone" className="training-panel__page">
      Go to the page of this phone
    </Link>
  );
  if (trouble === "removed" || (!known && offKey()?.removed))
    return (
      <section {...label("Training pictures")}>
        <p role="status">
          <b>This phone is off.</b> The owner of this server turned it off, so nothing new is saved. You can still
          delete what was saved.
        </p>
        {toPage}
      </section>
    );
  const saving = known && state.saving;
  // Someone who taps gets no pictures made, so neither of these is news then.
  const [numbers, problem] = visitorsProblem({
    ...state,
    ...{ trouble, ready: state.ready || tapping, paused: state.paused && !tapping },
  });
  return (
    <section {...label("Training pictures and camera log")}>
      <label className="switch">
        <input
          type="checkbox"
          role="switch"
          checked={saving || turningOn}
          disabled={busy}
          onChange={(e) => void turn(e.target.checked)}
        />
        <b>Save pictures and camera log</b>
      </label>
      {saving ? (
        <>
          <p className="muted">
            {tapping
              ? "While you score by tapping, this phone saves nothing new."
              : `Still pictures of the board and a log of the scoring go to ${location.host} during games, to train and test the camera. ${others} You or others can get in a picture, so tell everyone you play with.`}
          </p>
          {/* A screen reader says a problem at once, but not the numbers, which change with every picture. */}
          <p data-testid="training-progress">
            {numbers}
            <span role="status">{problem}</span>
          </p>
          <p data-testid="training-log">{logText(state)}</p>
          <p className="muted">
            {(waiting > 0 || logsWaiting > 0) && "Turning this off deletes what is still waiting. "}
            {(sent !== 0 || logUntil !== null) &&
              "What was already sent stays on this server for a year, or until you delete it."}
          </p>
        </>
      ) : turningOn ? (
        <p className="muted">Turning on. Nothing is saved yet.</p>
      ) : (
        <p className="muted">
          Off. Nothing is saved. When it's on, this phone sends still pictures of the board and a log of the scoring to{" "}
          {location.host} during games, to train and test the camera. {others} You or others can get in a picture. Only
          turn it on if everyone who plays is fine with it.
        </p>
      )}
      <TrainingAbout ai={ai} />
      {known && ((sent ?? 0) > 0 || logUntil !== null || waiting + logsWaiting > 0) && (
        <Button variant="danger" disabled={busy} onClick={() => void remove()}>
          Delete this phone's pictures and logs
        </Button>
      )}
      <Said said={said} testId="training-said" />
      {/* It was stopped there, and something of it can still be on the server. */}
      {!known && offKey() && toPage}
    </section>
  );
}
