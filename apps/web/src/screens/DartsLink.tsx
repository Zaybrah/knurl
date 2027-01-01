import { Button } from "@knurl/ui";
import { useState } from "react";
import { CopyLink } from "../components/CopyLink";
import { QrCode } from "../components/JoinQr";
import { askTraining, type TrainingOverview } from "../training/trainingApi";
import { dartsLinkDay, sessionsRoomText, sessionsText } from "../training/words";

const DAY = 24 * 3_600_000;
/**
 * The page that the link opens. Until that is there nobody can make one. The browser tests say that it is, in the page before it
 * loads: no address or setting does that.
 */
const IS_THERE = false;
export const canSendDarts = (): boolean => IS_THERE || "knurlSendDarts" in globalThis;
export const dartsUrl = (token: string): string => `${location.origin}/send-darts#${token}`;

/** For the owner: one link for everybody who wants to send pictures of their own board. He can show it again. */
export function DartsLink({
  code,
  link,
  room,
  now,
  busy,
  act,
}: {
  code: string;
  link: TrainingOverview["dartsLink"];
  /** In bytes. */
  room: number;
  now: number;
  busy: boolean;
  /** Does something, fetches the list again, and says `done`. */
  act: (work: () => Promise<unknown>, done: string) => Promise<void>;
}) {
  const [sessions, setSessions] = useState(30);
  const [days, setDays] = useState(14);
  const make = () =>
    act(() => askTraining({ code }, "POST", "/darts-link", { sessions, until: Date.now() + days * DAY }), "");
  const stop = () => {
    const question =
      "Stop this link? Nobody can send anything with it any more, also not who is busy now. What was sent stays.";
    if (confirm(question))
      void act(() => askTraining({ code }, "DELETE", "/darts-link"), "The link doesn't work any more.");
  };
  const isUsedUp = link ? link.used >= link.most : false;
  const tooFew = sessionsRoomText(link ? link.most - link.used : sessions, room);
  const stopButton = (
    <Button disabled={busy} onClick={stop}>
      Stop this link
    </Button>
  );
  return (
    <section className="stack training-text" aria-label="Ask for darts from other boards" data-testid="darts-link">
      <h2>Ask for darts from other boards</h2>
      {link ? (
        <>
          <p>
            Works until {dartsLinkDay(link.until, now)}.{" "}
            <b>
              {link.used} of {link.most} sessions used.
            </b>
            {isUsedUp && " Nobody else can begin. For more, stop this link and make a new one."}
          </p>
          {sessionsText(link) && <p>{sessionsText(link)}</p>}
          {tooFew && <p>{tooFew}</p>}
          {isUsedUp ? (
            <div className="training-block__actions">{stopButton}</div>
          ) : (
            <>
              <QrCode
                url={dartsUrl(link.token)}
                label="QR code of the link for everybody"
                className="training-link__qr"
              />
              <CopyLink url={dartsUrl(link.token)} beside={stopButton} />
            </>
          )}
        </>
      ) : (
        <>
          <p>
            One link for everybody: share it with friends or a club. Whoever opens it is asked first, and can only send
            pictures of a board.
          </p>
          <div className="training-choices">
            <label className="label" htmlFor="darts-sessions">
              Sessions
            </label>
            <select
              id="darts-sessions"
              className="input"
              value={sessions}
              onChange={(e) => setSessions(Number(e.target.value))}
            >
              {[10, 30, 100].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
            <label className="label" htmlFor="darts-days">
              Works for
            </label>
            <select id="darts-days" className="input" value={days} onChange={(e) => setDays(Number(e.target.value))}>
              <option value={3}>3 days</option>
              <option value={14}>2 weeks</option>
              <option value={30}>a month</option>
            </select>
          </div>
          <p role="status">{tooFew}</p>
          <div className="training-block__actions">
            <Button disabled={busy} onClick={() => void make()}>
              Make a link
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
