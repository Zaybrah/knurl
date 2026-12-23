import { Banner, Button } from "@knurl/ui";
import { useState, useSyncExternalStore } from "react";
import type { Training, TrainingState } from "../training/useTraining";
import "./training-panel.css";

const count = (n: number) => n.toLocaleString("en-US");

/** "212 sent · 3 waiting", or what stopped it. */
export function progressText({ sent, waiting, thrownAway, trouble }: TrainingState): string {
  switch (trouble) {
    case "no-room":
      return "Stopped: the server has no room for more pictures. Scoring goes on. Make room at /training first.";
    case "removed":
      return "Stopped: this phone may no longer send pictures. Turn it on again at /training.";
    case "enough":
      return "Stopped for today: this phone has sent the most it can in one day.";
    case "not-loaded":
      return "Stopped: a part of the app couldn't be loaded. Reload the page.";
    case "failing":
    case null: {
      const numbers = [...(sent === null ? [] : [`${count(sent)} sent`]), `${count(waiting)} waiting`].join(" · ");
      if (thrownAway) return `${numbers}. There's no room for more, so some are thrown away.`;
      return trouble ? `${numbers}. Sending doesn't work right now. This phone keeps trying.` : numbers;
    }
  }
}

/** Without a connection the number isn't known. */
export const deleteQuestion = (sent: number | null) =>
  `Delete all pictures from this phone, also ${sent === null ? "those" : `the ${count(sent)}`} already sent? This can't be undone.`;

/** The switch for training pictures under Camera settings, on a phone that was turned on at /training. */
export default function TrainingPanel({ training }: { training: Training }) {
  const state = useSyncExternalStore(training.subscribe, training.current);
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const { known, saving, waiting, trouble } = state;
  const during = async (work: () => Promise<void>) => {
    setBusy(true);
    setSaid(null);
    await work().finally(() => setBusy(false));
  };
  const remove = () =>
    during(async () => {
      const sent = await training.count().catch(() => null);
      if (!confirm(deleteQuestion(sent))) return;
      const done = await training.deleteAll();
      const { saving: on } = training.current();
      setSaid(
        done
          ? { text: on ? "Deleted. New pictures will still be saved." : "Deleted.", bad: false }
          : {
              text: "The waiting pictures are deleted. The ones on the server aren't: there's no connection. Try again.",
              bad: true,
            },
      );
    });
  if (!known) return null;
  return (
    <section className="training-panel stack" aria-label="Training pictures" data-testid="training-panel">
      <label className="training-switch">
        <input
          type="checkbox"
          role="switch"
          checked={saving}
          disabled={busy}
          onChange={(e) => {
            const on = e.target.checked;
            void during(() => training.turn(on));
          }}
        />
        <b>Save training pictures</b>
      </label>
      {saving ? (
        <>
          <p className="muted">
            A picture of the board after each dart, for training only. It goes to this server. People can get in it, so
            tell everyone you play with.
          </p>
          <p data-testid="training-progress" role="status">
            {progressText(state)}
          </p>
          {waiting > 0 && (
            <p className="muted">
              Turning this off deletes the {count(waiting)} that {waiting === 1 ? "is" : "are"} waiting.
            </p>
          )}
          {trouble === "no-room" && (
            <Button disabled={busy} onClick={() => void during(() => training.tryAgain())}>
              Try again
            </Button>
          )}
        </>
      ) : (
        <p className="muted">Off. No pictures are saved.</p>
      )}
      {trouble !== "removed" && (
        <Button variant="danger" disabled={busy} onClick={() => void remove()}>
          Delete this phone's pictures
        </Button>
      )}
      <p role="status" data-testid="training-said" className="training-panel__said">
        {said && !said.bad && said.text}
      </p>
      {said?.bad && <Banner tone="bad">{said.text}</Banner>}
    </section>
  );
}
