import { Banner, Button } from "@knurl/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Link } from "wouter";
import { isSaving, type Training, type TrainingState } from "../training/useTraining";
import type { RoomConnection } from "../useRoom";
import "./training-panel.css";

const count = (n: number) => n.toLocaleString("en-US");

/** "212 sent · 3 waiting", and what is wrong or stopped it. */
export function progressText({
  sent,
  waiting,
  thrownAway,
  trouble,
  paused,
}: Omit<TrainingState, "trouble"> & { trouble: Exclude<TrainingState["trouble"], "removed"> }): [
  numbers: string,
  problem: string,
] {
  const numbers = [...(sent === null ? [] : [`${count(sent)} sent`]), `${count(waiting)} waiting`].join(" · ");
  switch (trouble) {
    case "no-room":
      return ["", "Stopped: the server has no room for more pictures. Scoring goes on. Make room at /training first."];
    case "enough":
      return ["", "Stopped for today: this phone has sent the most it can in one day."];
    case "not-loaded":
      return ["", "Stopped: a part of the app couldn't be loaded. Scoring goes on. Reload the page to try again."];
    case "failing":
    case null:
      if (paused) return [`${numbers}. `, "Paused: no connection to the room. Pictures go on when it's back."];
      if (thrownAway) return [`${numbers}. `, "There's no room for more, so some are thrown away."];
      return trouble ? [`${numbers}. `, "Sending doesn't work right now. This phone keeps trying."] : [numbers, ""];
  }
}

/** Without a connection the number isn't known. */
export const deleteQuestion = (sent: number | null) =>
  `Delete all pictures from this phone, also ${sent === null ? "those" : `the ${count(sent)}`} already sent? This can't be undone. Copies on the owner's computer aren't deleted at once.`;

const START_TEST =
  "Start a test evening for everyone in this room? No camera scores then: people enter every dart on a remote.";

/** The switch for training pictures under Camera settings, on a phone that was turned on at /training. */
export default function TrainingPanel({
  training,
  room,
  tapping,
}: {
  training: Training;
  room: RoomConnection;
  tapping: boolean;
}) {
  const state = useSyncExternalStore(training.subscribe, training.current);
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    training.control("shown");
    return () => training.control("gone");
  }, [training]);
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
  // A switch that is on while nothing is saved would be wrong, and it can't turn anything on.
  if (trouble === "removed")
    return (
      <section className="training-panel stack" aria-label="Training pictures" data-testid="training-panel">
        <p role="status">
          <b>This phone is off.</b>{" "}
          {state.link
            ? "The owner of this server turned it off, so nothing new is saved. You can still delete what was saved."
            : "It may no longer send pictures. Turn it on again at /training."}
        </p>
        {state.link && (
          <Link href="/training/phone" className="training-panel__page">
            Go to the page of this phone
          </Link>
        )}
      </section>
    );
  const [numbers, problem] = progressText({ ...state, trouble, paused: state.paused && !tapping });
  const playing = room.game !== null && !room.game.finished;
  return (
    <section className="training-panel stack" aria-label="Training pictures" data-testid="training-panel">
      <label className="switch">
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
            {tapping
              ? "While you score by tapping, this phone makes no new pictures."
              : "Pictures of the board during games, for example after each dart, for training only. They go to this server. People can get in them, so tell everyone you play with."}
          </p>
          {/* A screen reader says a problem at once, but not the numbers, which change with every picture. */}
          <p data-testid="training-progress">
            {numbers}
            <span role="status">{problem}</span>
          </p>
          {waiting > 0 && (
            <p className="muted">
              Turning this off deletes{" "}
              {waiting === 1 ? "the picture that is waiting" : `the ${count(waiting)} that are waiting`}.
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
      {(room.testEvening || (isSaving(state) && !tapping)) && (
        <div className="training-panel__test">
          <label className="switch">
            <input
              type="checkbox"
              role="switch"
              checked={room.testEvening}
              disabled={busy || playing || room.status !== "open"}
              aria-describedby="test-evening-about"
              onChange={(e) => {
                const on = e.target.checked;
                if (on && !confirm(START_TEST)) return;
                void during(() =>
                  training.testEvening(on, room.clientId).catch(() =>
                    setSaid({
                      text: "That didn't work. Check the connection, and try again between games.",
                      bad: true,
                    }),
                  ),
                );
              }}
            />
            <span>
              <b>Test evening:</b> the camera only watches
            </span>
          </label>
          <p className="muted" id="test-evening-about">
            {room.testEvening &&
              "Its darts don't count. Score every dart by hand on a remote. It ends 2 hours after the last picture, or when no phone saves pictures any more. "}
            {playing && "You can change this between games."}
          </p>
        </div>
      )}
      <Button variant="danger" disabled={busy} onClick={() => void remove()}>
        Delete this phone's pictures
      </Button>
      <p role="status" data-testid="training-said" className="training-panel__said">
        {said && !said.bad && said.text}
      </p>
      {said?.bad && <Banner tone="bad">{said.text}</Banner>}
    </section>
  );
}
