import { Banner, Button } from "@knurl/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Link } from "wouter";
import { clock } from "../clock";
import { ONLY_TESTS } from "../training/onlyTests";
import { copiesStay, whoSees, type Ai } from "../training/whoSees";
import { isSaving, type Training, type TrainingState } from "../training/useTraining";
import type { RoomConnection } from "../useRoom";
import "./training-panel.css";

const count = (n: number) => n.toLocaleString("en-US");

/** What this phone saves: only pictures, or its log too. */
const kinds = (logs: boolean | null) => (logs ? "pictures and logs" : "pictures");

/** "212 sent · 3 waiting", and what is wrong or stopped it. */
export function progressText({
  ready,
  sent,
  waiting,
  logs,
  thrownAway,
  trouble,
  paused,
}: Omit<TrainingState, "trouble"> & { trouble: Exclude<TrainingState["trouble"], "removed"> }): [
  numbers: string,
  problem: string,
] {
  const numbers = `${logs ? "Pictures: " : ""}${sent === null ? "" : `${count(sent)} sent · `}${count(waiting)} waiting`;
  switch (trouble) {
    case "no-room":
      return [
        "",
        `Stopped: the server has no room for more ${kinds(logs)}. Scoring goes on. Make room at /training first.`,
      ];
    case "enough":
      return ["", "Stopped for today: this phone has sent the most it can in one day."];
    case "not-loaded":
      return [
        "",
        "No pictures are saved: a part of the app couldn't be loaded. Scoring goes on. Reload the page to try again, best between games.",
      ];
    case "failing":
    case null:
      if (!ready) return ["Getting ready. No pictures yet.", ""];
      if (paused) return [`${numbers}. `, "Paused: no connection to the room. Pictures go on when it's back."];
      if (thrownAway) return [`${numbers}. `, "There's no room for more, so some are thrown away."];
      return trouble ? [`${numbers}. `, "Sending doesn't work right now. This phone keeps trying."] : [numbers, ""];
  }
}

/** "Log: sent up to 22:14", with the day when that isn't today. */
export function logText({ logUntil, logsWaiting }: TrainingState, now = Date.now()): string {
  if (logUntil !== null) {
    const isToday = new Date(logUntil).toDateString() === new Date(now).toDateString();
    const day = isToday ? "" : `${new Date(logUntil).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}, `;
    return `Log: sent up to ${day}${clock(logUntil)}`;
  }
  return logsWaiting > 0 ? "Log: waiting to be sent" : "Log: nothing sent yet";
}

/** Without a connection the number isn't known. */
export const deleteQuestion = (sent: number | null, logs: boolean, ai: Ai) =>
  (logs
    ? "Delete all pictures and logs from this phone, also what was already sent?"
    : `Delete all pictures from this phone, also ${sent === null ? "those" : `the ${count(sent)}`} already sent?`) +
  ` This can't be undone. Copies on the owner's computer aren't deleted at once. ${copiesStay(ai)}`;

const START_TEST =
  "Start a test evening for everyone in this room? No camera scores then: people enter every dart on a remote.";

/** The switch for training pictures and the camera log under Camera settings, on a phone that was turned on at /training. */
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
  const [said, setSaid] = useState<{ text: string; bad: boolean; about?: "training" } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    training.control("shown");
    return () => training.control("gone");
  }, [training]);
  const { known, saving, logs, allows, waiting, logsWaiting, trouble } = state;
  const during = async (work: () => Promise<void>) => {
    setBusy(true);
    setSaid(null);
    await work().finally(() => setBusy(false));
  };
  const remove = () =>
    during(async () => {
      const sent = await training.count().catch(() => null);
      // A log that was sent goes too, also when no more is sent now.
      const { logUntil } = training.current();
      const hasLogs = logs === true || logUntil !== null;
      if (!confirm(deleteQuestion(sent, hasLogs, await whoSees()))) return;
      const done = await training.deleteAll();
      const { saving: on } = training.current();
      setSaid(
        done === "done"
          ? {
              text: on ? `Deleted. New ${logs ? "ones" : "pictures"} will still be saved.` : "Deleted.",
              bad: false,
            }
          : {
              text:
                done === "too-many"
                  ? "They're still on the server: this phone asked too often. Try again in a minute."
                  : `The waiting ${kinds(hasLogs)} are deleted. The ones on the server aren't: there's no connection. Try again.`,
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
  // Someone who taps gets no pictures made, so neither of these is news then.
  const [numbers, problem] = progressText({
    ...state,
    ...{ trouble, ready: state.ready || tapping, paused: state.paused && !tapping },
  });
  const playing = room.game !== null && !room.game.finished;
  return (
    <section
      className="training-panel stack"
      aria-label={logs ? "Training pictures and camera log" : "Training pictures"}
      data-testid="training-panel"
    >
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
        <b>{logs ? "Save pictures and camera log" : "Save training pictures"}</b>
      </label>
      {saving ? (
        <>
          <p className="muted">
            {tapping
              ? `While you score by tapping, this phone ${logs ? "saves nothing new" : "makes no new pictures"}.`
              : logs
                ? "Pictures of the board and a log of what the camera did, during games. They go to this server. People can get in the pictures, so tell everyone you play with."
                : "Pictures of the board during games, for example after each dart, for training only. They go to this server. People can get in them, so tell everyone you play with."}
          </p>
          {/* A screen reader says a problem at once, but not the numbers, which change with every picture. */}
          <p data-testid="training-progress">
            {numbers}
            <span role="status">{problem}</span>
          </p>
          {logs && <p data-testid="training-log">{logText(state)}</p>}
          {allows !== null && (
            <>
              <label className="training-check">
                <input
                  type="checkbox"
                  checked={allows}
                  disabled={busy}
                  onChange={(e) => {
                    const next = e.target.checked;
                    const say = (text: string, bad: boolean) => setSaid({ text, bad, about: "training" });
                    void during(() =>
                      training.mayTrain(next).then(
                        () => say(next ? "Saved." : ONLY_TESTS, false),
                        () => say("That didn't work. Check the connection, and try again.", true),
                      ),
                    );
                  }}
                />
                <span>Also use them to train the camera</span>
              </label>
              <Said said={said?.about === "training" ? said : null} testId="training-said-about-training" />
            </>
          )}
          {logs === false && (
            <label className="training-check">
              <input type="checkbox" checked={false} onChange={() => training.answerLogs(true)} />
              <span>Also send the camera log</span>
            </label>
          )}
          {logs === null && (
            <div className="training-panel__ask stack">
              <p>
                <b>New: send the camera log too.</b> It says which darts the camera saw and when, where the board was,
                the score and what people changed in it, and how fast the camera works on this phone. No pictures or
                names. Then nobody has to save it by hand.
              </p>
              <div className="training-panel__answers">
                <Button onClick={() => training.answerLogs(true)}>Send the log too</Button>
                <Button onClick={() => training.answerLogs(false)}>Pictures only</Button>
              </div>
            </div>
          )}
          {(waiting > 0 || logsWaiting > 0) && (
            <p className="muted">
              Turning this off deletes{" "}
              {logs
                ? "what is still waiting"
                : waiting === 1
                  ? "the picture that is waiting"
                  : `the ${count(waiting)} that are waiting`}
              .
            </p>
          )}
          {trouble === "no-room" && (
            <Button disabled={busy} onClick={() => void during(() => training.tryAgain())}>
              Try again
            </Button>
          )}
        </>
      ) : (
        <p className="muted">{logs ? "Off. Nothing is saved." : "Off. No pictures are saved."}</p>
      )}
      {(room.testEvening || (isSaving(state) && !tapping)) && (
        <div className="training-panel__test">
          <label className="switch">
            <input
              type="checkbox"
              role="switch"
              checked={room.testEvening}
              disabled={busy || playing || room.status !== "open" || room.boards !== null}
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
            {room.boards ? "Not while you play from two homes." : playing && "You can change this between games."}
          </p>
        </div>
      )}
      <Button variant="danger" disabled={busy} onClick={() => void remove()}>
        Delete this phone's pictures{(logs || state.logUntil !== null) && " and logs"}
      </Button>
      <Said said={said?.about ? null : said} testId="training-said" />
    </section>
  );
}

/** What came of it, right below what was pressed. */
export function Said({ said, testId }: { said: { text: string; bad: boolean } | null; testId: string }) {
  return (
    <>
      <p role="status" data-testid={testId} className="training-panel__said">
        {said && !said.bad && said.text}
      </p>
      {said?.bad && <Banner tone="bad">{said.text}</Banner>}
    </>
  );
}
