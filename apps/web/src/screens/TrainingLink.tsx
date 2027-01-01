import { Button } from "@knurl/ui";
import { useEffect, useRef, useState } from "react";
import { QrCode } from "../components/JoinQr";
import { linkUrl } from "../training/link";
import { askTraining } from "../training/trainingApi";
import { linkUntil } from "../training/words";
import { CopyLink } from "../components/CopyLink";
import { trialIsThere } from "../whichModel";

/** How often the page looks whether the link that it shows was used. */
const LOOK_EVERY_MS = 5000;

/**
 * For the owner: a link that turns on one other phone, without the private code there. `waits`: the link that waits to be
 * used, as the server says. The link itself is only in the answer when it is made, so it can be seen once. `added`: when
 * a phone was last turned on with one.
 */
export function TrainingLink({
  code,
  waits,
  added,
  now,
  busy,
  act,
  refresh,
  say,
}: {
  code: string;
  waits: { until: number; tries: boolean } | null;
  added: number;
  now: number;
  busy: boolean;
  /** Does something, fetches the list again, and says `done`. */
  act: (work: () => Promise<unknown>, done: () => string) => Promise<void>;
  refresh: () => Promise<unknown>;
  say: (text: string) => void;
}) {
  const [made, setMade] = useState<{ token: string; until: number; tries: boolean } | null>(null);
  /** The other model can be there: then a link can also ask the phone to try it. */
  const [hasTrial, setHasTrial] = useState(false);
  const [tries, setTries] = useState(false);
  useEffect(() => {
    let live = true;
    void trialIsThere().then((there) => live && setHasTrial(there));
    return () => {
      live = false;
    };
  }, []);
  /** `added` from when a link was last seen waiting, which wasn't cancelled here since. */
  const waited = useRef<number | null>(null);
  const until = waits?.until ?? null;
  useEffect(() => {
    if (until !== null) {
      waited.current = added;
      return;
    }
    // Otherwise it was cancelled somewhere else, or it is too old by now.
    if (waited.current !== null && added > waited.current) say("The link was used: a phone was added.");
    waited.current = null;
    setMade(null);
  }, [until, added, say]);
  const shown = made !== null && made.until === until;
  useEffect(() => {
    if (!shown) return;
    const look = setInterval(() => {
      if (document.visibilityState === "visible") refresh().catch(() => undefined);
    }, LOOK_EVERY_MS);
    return () => clearInterval(look);
  });

  const make = () => {
    let replaced = false;
    return act(
      async () => {
        const its = { tries: hasTrial && tries };
        type Link = { token: string; until: number; replaced: boolean };
        const link = await askTraining<Link>({ code }, "POST", "/link", its);
        ({ replaced } = link);
        setMade({ ...link, ...its });
      },
      () => (replaced ? "The link from before doesn't work any more." : ""),
    );
  };
  const cancel = () =>
    act(
      async () => {
        await askTraining({ code }, "DELETE", "/link");
        waited.current = null;
      },
      () => "The link doesn't work any more.",
    );
  const cancelButton = (
    <Button disabled={busy} onClick={() => void cancel()}>
      Cancel this link
    </Button>
  );
  const alsoTries = <p>That phone then also tries the new camera model, for a week.</p>;
  const choice = hasTrial && (
    <label className="training-check">
      <input type="checkbox" checked={tries} disabled={busy} onChange={(e) => setTries(e.target.checked)} />
      <span>With the new camera model, for a week</span>
    </label>
  );
  return (
    <section className="stack training-link" aria-label="Turn on another phone" data-testid="training-link">
      <h3>Turn on another phone</h3>
      {shown ? (
        <>
          <QrCode
            url={linkUrl(made.token, made.tries)}
            label="QR code of the link for one phone"
            className="training-link__qr"
          />
          <p>
            <b>Best: scan this with the camera app of the other phone.</b> Then it opens in the browser of that phone.
          </p>
          <p>Not in the same place? Send the link. It works for one phone, until {linkUntil(made.until, now)}.</p>
          {made.tries && alsoTries}
          <CopyLink key={made.token} url={linkUrl(made.token, made.tries)} beside={cancelButton} />
        </>
      ) : waits ? (
        <>
          <p>A link is waiting to be used. It works until {linkUntil(waits.until, now)}.</p>
          {hasTrial && waits.tries && alsoTries}
          {choice}
          <div className="training-block__actions">
            <Button disabled={busy} onClick={() => void make()}>
              Make a new link
            </Button>
            {cancelButton}
          </div>
        </>
      ) : (
        <>
          <p>
            Make a link for one phone, for example a friend's. Your private code isn't needed there, and that phone
            can't show anyone's pictures.
          </p>
          {choice}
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
