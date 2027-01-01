import { Banner, Button } from "@knurl/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Link } from "wouter";
import { CopyLink } from "../components/CopyLink";
import { TrainingAbout, WhoElse } from "../components/TrainingAbout";
import { NotFound } from "../components/NotFound";
import { isInsideApp } from "../insideApp";
import {
  deleteAndStop,
  fromCookie,
  type Left,
  leftOf,
  LinkError,
  linkProblem,
  linkUrl,
  PHONE_PAGE,
  sayAllows,
  stopPhone,
  tokenIn,
  triesIn,
  turnOnByLink,
} from "../training/link";
import { ONLY_TESTS } from "../training/onlyTests";
import { offKey, savedKey, turnedOff, type OffKey } from "../training/phone";
import { askTraining, TrainingError, trainingExists, type OwnPhone } from "../training/trainingApi";
import { copiesStay, toldWith, useWhoSees, type Ai } from "../training/whoSees";
import { outcome } from "../training/words";
import { trialUntil } from "../components/TrialLine";
import { TRIAL } from "../trialModel";
import { endTrial, nextTrial, startTrial } from "../whichModel";
import "../components/training-ask.css";
import "./training.css";

/** For a phone that isn't the owner's: he has nothing to do with turning it on. */
const TURN_ON = "You can turn it on under Camera settings, on the camera page.";
const change = (ai: Ai) =>
  `You can change this at any time. But copies on the owner's computer follow later, copies ${ai === null ? "that others have" : `at ${ai}`} don't change, and what the camera has already learned stays.`;

type State =
  | { is: "opening" | "no-training" | "old-link" | "no-link" | "can-turn-on" | "on-a-pc" | "declined" }
  /** It was on before: its user stopped it, or the owner of the server `removed` it. `named`: AI services were, before its yes. */
  | { is: "off"; removed: boolean; visitor: boolean; named: boolean; left: Exclude<Left, "unknown"> }
  | { is: "deleted"; copies: boolean }
  /** `tooMany`: the server said no, because this phone asked too often. */
  | { is: "not-deleted"; tooMany?: boolean }
  | { is: "not-known" }
  /** `token`: of the link, which nothing has used up yet. `tries`: the phone then also tries another camera model. */
  | { is: "asks"; token: string; tries: boolean }
  /** `phone`: null while there is no answer from the server. `offers`: the link asks it to try another camera model. */
  | { is: "on"; phone: OwnPhone | null; offers?: boolean };

const OLD_LINK = "This link doesn't work any more. Ask for a new one.";

/** What this phone is now, and what the link in the address is for. Asking uses the link up for nobody. */
async function look(): Promise<State> {
  const mine = savedKey();
  const token = tokenIn(location.hash);
  const tries = TRIAL !== null && triesIn(location.hash);
  const onAPc = matchMedia("(hover: hover) and (pointer: fine)").matches;
  const works = () =>
    askTraining({ link: token! }, "GET", "/phones/link").then(
      () => true,
      // Without an answer nobody knows. The page can still be read, and says it after a yes.
      (e: unknown) => !(e instanceof TrainingError && e.problem === "gone"),
    );
  if (mine) {
    // A phone that the owner chose needs no other link, only the question about the model.
    const on = { is: "on", offers: tries && !mine.visitor && nextTrial() === null } as const;
    try {
      const phone = await askTraining<OwnPhone>({ key: mine.key }, "GET", "/phone");
      if (mine.visitor && token && !onAPc && (await works())) return { is: "asks", token, tries };
      return { ...on, phone };
    } catch (e) {
      if (!(e instanceof TrainingError) || e.problem !== "code") return { ...on, phone: null };
      // The owner of the server removed it.
      turnedOff(mine, { removed: true });
    }
  }
  if (offKey()?.deleting) return { is: "not-deleted" };
  if (!(await trainingExists().catch(() => true))) return { is: "no-training" };
  // The browser may have thrown away what was kept here. Then its cookie still lets it delete.
  const { asks } = offKey() ? { asks: false } : await fromCookie().catch(() => ({ asks: false }));
  const off = offKey();
  if (token && !onAPc && (await works())) return { is: "asks", token, tries };
  // Also with the link that it was turned on with, long ago: that is how people find this page again.
  if (off) return whenOff(off);
  return { is: !token ? (asks ? "can-turn-on" : "no-link") : onAPc ? "on-a-pc" : "old-link" };
}

async function whenOff(off: OffKey): Promise<State> {
  const left = await leftOf(off);
  return left === "unknown"
    ? { is: "not-known" }
    : { is: "off", removed: off.removed === true, visitor: off.visitor === true, named: off.ai === true, left };
}

/**
 * /training/phone: for someone who was sent a link, to turn this phone on without the private code. After that it is the
 * place to stop, or to delete everything of this phone.
 */
export default function TrainingPhone() {
  const [state, setState] = useState<State>({ is: "opening" });
  /** Someone did something, so the title gets the focus. Not when the page opens. */
  const [acted, setActed] = useState(0);
  const ai = useWhoSees();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let live = true;
    const open = () => void look().then((s) => live && setState(s));
    open();
    // Another link in the same tab.
    window.addEventListener("hashchange", open);
    return () => {
      live = false;
      window.removeEventListener("hashchange", open);
    };
  }, []);
  useEffect(() => {
    if (acted > 0) title.current?.focus();
  }, [acted]);
  const go = (next: State) => {
    setState(next);
    setActed((n) => n + 1);
  };

  if (state.is === "opening" || ai === undefined) return <main className="phone" aria-busy="true" />;
  if (state.is === "no-training") return <NotFound />;
  const heading = (text: string) => (
    <h1 className="phone-title" tabIndex={-1} ref={title}>
      {text}
    </h1>
  );
  const page = (name: string, ...children: ReactNode[]) => (
    <main className="phone training training-text">
      {heading(name)}
      {...children}
    </main>
  );
  const home = (
    <Link key="home" href="/" className="k-btn">
      Go to Knurl
    </Link>
  );
  const TITLE = "Help improve the camera";
  switch (state.is) {
    case "asks":
      return (
        <main className="phone training training-text">
          {heading(TITLE)}
          <Asks token={state.token} tries={state.tries} ai={ai} onDone={go} />
        </main>
      );
    case "on":
      return (
        <main className="phone training training-text">
          {heading(savedKey()?.saving === false ? "Saving is off" : "This phone is on")}
          <IsOn phone={state.phone} offers={state.offers === true} ai={ai} onDone={go} />
        </main>
      );
    case "old-link":
      return page(TITLE, <p key="text">{OLD_LINK}</p>, home);
    case "no-link":
      return page(
        TITLE,
        <p key="text">This phone is off. To turn it on, ask the owner of this server for a link.</p>,
        home,
      );
    case "can-turn-on":
      return page("This phone is off", <p key="text">{TURN_ON}</p>, <TrainingAbout key="about" ai={ai} />, home);
    case "on-a-pc":
      return page(TITLE, <p key="text">Open this link on the phone that you use as the camera.</p>);
    case "declined":
      return page(TITLE, <p key="text">Nothing was turned on. You can close this page.</p>);
    case "off":
      return page("This phone is off", <IsOff key="off" {...state} ai={ai} home={home} onDone={go} />);
    case "deleted":
      return page(
        "This phone is off",
        <p key="text">Everything from it is deleted from the server. {copiesStay(ai)}</p>,
        state.copies && (
          <p key="copies">
            The owner can still have copies on a computer. Copies that are fetched automatically go the next time that
            happens. Ask the owner to delete any others. If you allowed training, what the camera has already learned
            stays.
          </p>
        ),
        home,
      );
    case "not-known":
      return page(
        "This phone is off",
        <p key="text">
          The server doesn't know this phone any more, so this page can't tell whether anything is left there. Ask the
          owner of this server.
        </p>,
        home,
      );
    case "not-deleted":
      return page("This phone is off", <TryDelete key="try" tooMany={state.tooMany === true} onDone={go} />);
  }
}

/** `what` goes from the server at once. */
const Deleting = ({ what, ai }: { what: string; ai: Ai }) => (
  <p>
    <b>Deleting</b> removes {what} from the server at once. The owner can also have copies on a computer. Copies that
    are fetched automatically go the next time that happens, others only when the owner deletes them. If you allowed
    training, what the camera has already learned stays. {copiesStay(ai)}
  </p>
);

/** What it means for the games on this phone, behind each sentence that says that it tries one. */
const NEW_MODEL =
  "That's the part that counts your darts. It can miss a dart that lands close beside another one, so check every turn. You can go back between games, under Camera settings.";

function Asks({ token, tries, ai, onDone }: { token: string; tries: boolean; ai: Ai; onDone: (next: State) => void }) {
  const [allows, setAllows] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const inApp = isInsideApp(navigator.userAgent);
  const yes = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const { key } = await turnOnByLink(token, allows, toldWith(ai));
      if (tries) startTrial();
      else endTrial();
      // The link is used up, so it has no place in the address or the history any more.
      history.replaceState(null, "", PHONE_PAGE);
      const phone = await askTraining<OwnPhone>({ key }, "GET", "/phone").catch(() => null);
      onDone({ is: "on", phone });
    } catch (e) {
      if (e instanceof LinkError && e.problem === "gone") return onDone({ is: "old-link" });
      setProblem(linkProblem(e, navigator.onLine));
      setBusy(false);
    }
  };
  return (
    <>
      {/* First: nothing on this page is any use there. */}
      {inApp && (
        <>
          <Banner tone="bad">
            This page is open inside another app, such as WhatsApp. Copy the link, and open it in the browser you play
            in.
          </Banner>
          <CopyLink url={linkUrl(token, tries)} primary />
        </>
      )}
      <p>
        Knurl's camera counts darts by itself, but it still makes mistakes. If you turn this on, this phone saves what
        its camera sees during games. The owner of this Knurl server uses that to find out what goes wrong.
      </p>
      {tries && (
        <p>
          <b>This phone then also tries a new camera model,</b> for a week. {NEW_MODEL}
        </p>
      )}
      <section className="stack">
        <h2>What is saved</h2>
        <ul>
          <li>
            <b>Pictures of the board,</b> for example after each dart. People can get in them: an arm, a hand or a face.
            If the phone can't find the board, a picture can show more of the room, at most 5 times an hour.
          </li>
          <li>
            <b>A log of what the camera did:</b> which darts it saw and when, where the board was, the score and what
            people changed in it, and how fast the camera works on this phone.
          </li>
          <li>
            <b>About this phone:</b> which kind it is, the browser and the system with their versions, whether this page
            is open inside another app, how many cameras it has on the back, which one was used, and how large its
            pictures are and can be. That shows on which phones the camera works well.
          </li>
          <li>
            <b>Not saved:</b> video, sound, names and the room code.
          </li>
        </ul>
      </section>
      <section className="stack">
        <h2>Who can see it</h2>
        <p>
          It goes to {location.host}. Someone with the private code of this server can see it. The owner doesn't publish
          it.
        </p>
        <WhoElse ai={ai} />
      </section>
      <section className="stack">
        <h2>How long</h2>
        <p>
          On this server until you or the owner deletes it. You can stop at any time, and delete everything from this
          phone there. The owner can also have copies on a computer. Those aren't deleted at once. {copiesStay(ai)}
        </p>
      </section>
      <p>
        <b>Tell the people you play with.</b> They can be in a picture too. The TV and this phone show it while pictures
        are saved.
      </p>
      <label className="training-check training-check--long">
        <input type="checkbox" checked={allows} disabled={busy} onChange={(e) => setAllows(e.target.checked)} />
        <span>
          <b>My pictures and logs may also be used to train the camera.</b> Without this, they are only used to test it.{" "}
          {ai === null ? "The owner can show them to others either way." : "An AI service can look at them either way."}{" "}
          {change(ai)}
        </span>
      </label>
      {(offKey() || savedKey()) && (
        <p>This phone was on before. Your choice about training also counts for what it sent then.</p>
      )}
      {!inApp && (
        <p>
          <b>First check that this is the browser you play in,</b> such as Safari or Chrome. Did you open this from
          WhatsApp or another app? Then copy the link and open it in that browser. It only works where you turn it on,
          so not in Knurl on your home screen.
        </p>
      )}
      {!inApp && <CopyLink url={linkUrl(token, tries)} />}
      <div className="stack">
        {problem && <Banner tone="bad">{problem}</Banner>}
        <Button variant={inApp ? "secondary" : "primary"} disabled={busy} onClick={() => void yes()}>
          Yes, turn it on
        </Button>
        <Button disabled={busy} onClick={() => onDone({ is: "declined" })}>
          No, thanks
        </Button>
      </div>
      <p>
        <Link href="/privacy">How Knurl handles your data</Link>
      </p>
    </>
  );
}

function IsOn({
  phone,
  offers,
  ai,
  onDone,
}: {
  phone: OwnPhone | null;
  offers: boolean;
  ai: Ai;
  onDone: (next: State) => void;
}) {
  const [trial, setTrial] = useState(nextTrial);
  const [allows, setAllows] = useState(phone?.allows ?? false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null);
  const allow = async (next: boolean) => {
    setBusy(true);
    setSaid(null);
    setAllows(next);
    try {
      await sayAllows(savedKey()!.key, next);
      setSaid({ text: next ? "Saved." : ONLY_TESTS, bad: false });
    } catch (e) {
      const unknown = e instanceof TrainingError && e.problem === "offline";
      setAllows(!next);
      setSaid({ text: unknown ? outcome.unknown("changed") : outcome.refused("changed"), bad: true });
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    const question = "Stop on this phone? What hasn't been sent is deleted. What was already sent stays on the server.";
    if (!confirm(question)) return;
    setBusy(true);
    const off = await stopPhone();
    onDone(off ? await whenOff(off) : { is: "no-link" });
  };
  const remove = async () => {
    const question =
      "Stop, and delete all pictures and logs from this phone, also the ones already sent? This can't be undone. Copies on the owner's computer aren't deleted at once.";
    if (!confirm(`${question} ${copiesStay(ai)}`)) return;
    setBusy(true);
    onDone(await afterDelete());
  };
  const isAsked = !trial && offers;
  const tries = useRef<HTMLParagraphElement>(null);
  return (
    <>
      {isAsked && (
        <section className="stack">
          <p>
            <b>The owner of this server asks you to try a new camera model on this phone,</b> for a week. {NEW_MODEL}
          </p>
          <div>
            <Button
              onClick={() => {
                startTrial();
                history.replaceState(null, "", PHONE_PAGE);
                flushSync(() => setTrial(nextTrial()));
                // The button is gone, and this stands further down.
                tries.current?.focus();
              }}
            >
              Try the new camera model
            </Button>
          </div>
        </section>
      )}
      <p>
        {savedKey()?.saving === false
          ? "This phone saves nothing now. You can turn it on again under Camera settings, on the camera page."
          : `It saves pictures${savedKey()?.logs ? " and its camera log" : ""} during games, when its camera counts.${isAsked ? "" : " You don't have to do anything else."}`}
      </p>
      <ul>
        <li>
          <b>Always use Knurl in this browser on this phone.</b> In another browser, or as an app on your home screen,
          it isn't on.
        </li>
        <li>It uses data. Play on Wi-Fi if yours is limited.</li>
        <li>To stop or delete: come back to this page, or open Camera settings on the camera page.</li>
      </ul>
      {savedKey()?.visitor && <TrainingAbout ai={ai} />}
      {trial && !trial.failed && (
        <p role="status" ref={tries} tabIndex={-1}>
          <b>It tries a new camera model until {trialUntil(trial.until)}.</b> {NEW_MODEL}
        </p>
      )}
      {phone?.link && (
        <label className="training-check training-check--long">
          <input type="checkbox" checked={allows} disabled={busy} onChange={(e) => void allow(e.target.checked)} />
          <span>
            <b>My pictures and logs may also be used to train the camera.</b> {change(ai)}
          </span>
        </label>
      )}
      <p role="status">{said && !said.bad && said.text}</p>
      {said?.bad && <Banner tone="bad">{said.text}</Banner>}
      <div className="stack">
        {/* Loads the page again: a camera that ran in this one still has its own model in memory. */}
        <a href="/" className="k-btn k-btn--primary">
          Go to Knurl
        </a>
        <Button disabled={busy} onClick={() => void stop()}>
          Stop
        </Button>
      </div>
      <Deleting what="everything of this phone" ai={ai} />
      <div className="stack">
        <Button variant="danger" disabled={busy} onClick={() => void remove()}>
          Stop and delete everything
        </Button>
      </div>
    </>
  );
}

function IsOff({
  removed,
  visitor,
  named,
  left,
  ai,
  home,
  onDone,
}: Omit<Extract<State, { is: "off" }>, "is"> & { ai: Ai; home: ReactNode; onDone: (next: State) => void }) {
  const [busy, setBusy] = useState(false);
  const during = (work: () => Promise<State>) => {
    setBusy(true);
    void work().then((next) => {
      setBusy(false);
      onDone(next);
    });
  };
  const remove = () => {
    const question =
      left === "copies"
        ? "Delete the copies that were fetched automatically? They go the next time that happens. This can't be undone."
        : "Delete all pictures and logs from this phone? This can't be undone. Copies on the owner's computer aren't deleted at once.";
    if (confirm(`${question} ${copiesStay(ai)}`)) during(afterDelete);
  };
  return (
    <>
      <p>
        {removed ? "The owner of this server turned it off, so nothing new is saved." : "Nothing new is saved."}{" "}
        {!visitor
          ? "To turn it on again, ask for a new link."
          : !removed && "You can turn it on again under Camera settings, on the camera page."}
      </p>
      {left === "server" && (
        <>
          <p>
            <b>Your earlier pictures and logs are still on the server,</b> until you or the owner deletes them
            {visitor && ", for a year at most"}.
          </p>
          <Deleting what="them" ai={ai} />
        </>
      )}
      {left === "copies" && (
        <p>
          Nothing from this phone is on the server any more, but the owner can still have copies on a computer.{" "}
          <b>Deleting</b> removes the ones that are fetched automatically, the next time that happens. Others only go
          when the owner deletes them. If you allowed training, what the camera has already learned stays.{" "}
          {copiesStay(ai)}
        </p>
      )}
      {left === "nothing" && <p>Nothing from this phone is on the server any more.{named && ` ${copiesStay(ai)}`}</p>}
      {left === "no-answer" && (
        <Banner tone="bad">
          The server didn't answer, so this page can't tell whether anything from this phone is still there. Try again.
        </Banner>
      )}
      <div className="stack">
        {left === "no-answer" && (
          <Button disabled={busy} onClick={() => during(look)}>
            Try again
          </Button>
        )}
        {home}
        {(left === "server" || left === "copies") && (
          <Button variant="danger" disabled={busy} onClick={remove}>
            {left === "copies" ? "Delete the fetched copies" : "Delete everything from this phone"}
          </Button>
        )}
      </div>
    </>
  );
}

async function afterDelete(): Promise<State> {
  const done = await deleteAndStop();
  if (done === "not-yet" || done === "too-many") return { is: "not-deleted", tooMany: done === "too-many" };
  if (done === "unknown") return { is: "not-known" };
  return { is: "deleted", copies: done === "deleted-with-copies" };
}

function TryDelete({ tooMany, onDone }: { tooMany: boolean; onDone: (next: State) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Banner tone="bad">
        {tooMany
          ? "Its pictures and logs are still on the server: this phone asked too often. Try again in a minute."
          : "Its pictures and logs aren't deleted yet: the server didn't answer. Try again."}
      </Banner>
      <Button
        variant="danger"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void afterDelete().then((next) => {
            setBusy(false);
            onDone(next);
          });
        }}
      >
        Try again
      </Button>
    </>
  );
}
