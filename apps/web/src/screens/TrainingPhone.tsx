import { Banner, Button } from "@knurl/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { NotFound } from "../components/NotFound";
import {
  deleteAndStop,
  isInsideApp,
  LinkError,
  linkProblem,
  linkUrl,
  PHONE_PAGE,
  sayAllows,
  stopPhone,
  tokenIn,
  turnOnByLink,
} from "../training/link";
import { leavingKey, savedKey, saveKey } from "../training/phone";
import { askTraining, TrainingError, trainingExists, type OwnPhone } from "../training/trainingApi";
import { outcome } from "../training/words";
import "./training.css";

type State =
  | { is: "opening" | "no-training" | "old-link" | "no-link" | "on-a-pc" | "declined" | "stopped" }
  | { is: "deleted"; copies: boolean }
  | { is: "not-deleted" | "not-known" }
  /** `token`: of the link, which nothing has used up yet. */
  | { is: "asks"; token: string }
  /** `phone`: null while there is no answer from the server. */
  | { is: "on"; phone: OwnPhone | null };

const OLD_LINK = "This link doesn't work any more. Ask for a new one.";

/** What this phone is now, and what the link in the address is for. Asking uses the link up for nobody. */
async function look(): Promise<State> {
  const mine = savedKey();
  if (mine) {
    try {
      return { is: "on", phone: await askTraining<OwnPhone>({ key: mine.key }, "GET", "/phone") };
    } catch (e) {
      if (!(e instanceof TrainingError) || e.problem !== "code") return { is: "on", phone: null };
      // The owner of the server removed it.
      saveKey(null);
    }
  }
  if (leavingKey()) return { is: "not-deleted" };
  if (!(await trainingExists().catch(() => true))) return { is: "no-training" };
  const token = tokenIn(location.hash);
  if (!token) return { is: "no-link" };
  if (matchMedia("(hover: hover) and (pointer: fine)").matches) return { is: "on-a-pc" };
  const works = await askTraining({ link: token }, "GET", "/phones/link").then(
    () => true,
    // Without an answer nobody knows. The page can still be read, and says it after a yes.
    (e: unknown) => !(e instanceof TrainingError && e.problem === "gone"),
  );
  return works ? { is: "asks", token } : { is: "old-link" };
}

/**
 * /training/phone: for someone who was sent a link, to turn this phone on without the private code. After that it is the
 * place to stop, or to delete everything of this phone.
 */
export default function TrainingPhone() {
  const [state, setState] = useState<State>({ is: "opening" });
  /** Someone did something, so the title gets the focus. Not when the page opens. */
  const [acted, setActed] = useState(0);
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

  if (state.is === "opening") return <main className="phone" aria-busy="true" />;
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
          <Asks token={state.token} onDone={go} />
        </main>
      );
    case "on":
      return (
        <main className="phone training training-text">
          {heading(savedKey()?.saving === false ? "Saving is off" : "This phone is on")}
          <IsOn phone={state.phone} onDone={go} />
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
    case "on-a-pc":
      return page(TITLE, <p key="text">Open this link on the phone that you use as the camera.</p>);
    case "declined":
      return page(TITLE, <p key="text">Nothing was turned on. You can close this page.</p>);
    case "stopped":
      return page("This phone is off", <p key="text">To turn it on again, ask for a new link.</p>, home);
    case "deleted":
      return page(
        "This phone is off",
        <p key="text">
          Everything from it is deleted from the server.{state.copies && " Copies that were already downloaded aren't."}
        </p>,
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
      return page("This phone is off", <TryDelete key="try" onDone={go} />);
  }
}

function Asks({ token, onDone }: { token: string; onDone: (next: State) => void }) {
  const [allows, setAllows] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const inApp = isInsideApp(navigator.userAgent);
  const yes = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const { key } = await turnOnByLink(token, allows);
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
      <p>
        Knurl's camera counts darts by itself, but it still makes mistakes. If you turn this on, this phone saves what
        its camera sees during games. The owner of this Knurl server uses that to find out what goes wrong.
      </p>
      <section className="stack">
        <h2>What is saved</h2>
        <ul>
          <li>
            <b>Pictures of the board,</b> for example after each dart. People can get in them: an arm, a hand or a face.
            If the phone can't find the board, a picture can show more of the room, at most 5 times an hour.
          </li>
          <li>
            <b>A log of what the camera did:</b> which darts it saw and when, where the board was, and the score.
          </li>
          <li>
            <b>Not saved:</b> video, sound, names and the room code.
          </li>
        </ul>
      </section>
      <section className="stack">
        <h2>Who can see it</h2>
        <p>
          It goes to {location.host}. Only someone with the private code of this server can see it. It isn't published.
        </p>
      </section>
      <section className="stack">
        <h2>How long</h2>
        <p>Until you or the owner deletes it. You can stop and delete everything from this phone at any time.</p>
      </section>
      <p>
        <b>Tell the people you play with.</b> They can be in a picture too. The TV and this phone show it while pictures
        are saved.
      </p>
      <label className="training-check training-check--long">
        <input type="checkbox" checked={allows} disabled={busy} onChange={(e) => setAllows(e.target.checked)} />
        <span>
          <b>My pictures and logs may also be used to train the camera.</b> Without this, they are only used to test it.
          What the camera has learned from a picture can't be taken back.
        </span>
      </label>
      {inApp ? (
        <Banner tone="bad">
          This page is open inside another app, such as WhatsApp. Copy the link, and open it in the browser you play in.
        </Banner>
      ) : (
        <p>
          <b>First check that this is the browser you play in,</b> such as Safari or Chrome. Did you open this from
          WhatsApp or another app? Then copy the link and open it in that browser. It only works where you turn it on.
        </p>
      )}
      <CopyLink url={linkUrl(token)} primary={inApp} />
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

/** Copying uses nothing up. Where a page may not copy, the link itself is there to select. */
export function CopyLink({ url, primary = false }: { url: string; primary?: boolean }) {
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  const field = useRef<HTMLInputElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
  };
  useEffect(() => {
    if (copied === "failed") field.current?.select();
  }, [copied]);
  return (
    <div className="stack training-copy">
      <Button variant={primary ? "primary" : "secondary"} onClick={() => void copy()}>
        Copy link
      </Button>
      <p role="status">{copied === "yes" && "Link copied."}</p>
      {copied === "failed" && (
        <label className="stack">
          <span className="label">Copy this link</span>
          <input ref={field} className="input" readOnly value={url} onFocus={(e) => e.target.select()} />
        </label>
      )}
    </div>
  );
}

function IsOn({ phone, onDone }: { phone: OwnPhone | null; onDone: (next: State) => void }) {
  const [allows, setAllows] = useState(phone?.allows ?? false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null);
  const allow = async (next: boolean) => {
    setBusy(true);
    setSaid(null);
    setAllows(next);
    try {
      await sayAllows(savedKey()!.key, next);
      setSaid({ text: "Saved.", bad: false });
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
    await stopPhone(savedKey()?.key ?? "");
    onDone({ is: "stopped" });
  };
  const remove = async () => {
    const question =
      "Stop, and delete all pictures and logs from this phone, also the ones already sent? This can't be undone.";
    if (!confirm(question)) return;
    setBusy(true);
    onDone(await afterDelete());
  };
  return (
    <>
      <p>
        {savedKey()?.saving === false
          ? "This phone saves nothing now. You can turn it on again under Camera settings, on the camera page."
          : "It saves pictures and its camera log during games, when its camera counts. You don't have to do anything else."}
      </p>
      <ul>
        <li>
          <b>Always use Knurl in this browser on this phone.</b> In another browser, or as an app on your home screen,
          it isn't on.
        </li>
        <li>It uses data. Play on Wi-Fi if yours is limited.</li>
        <li>To stop or delete: come back to this page, or open Camera settings on the camera page.</li>
      </ul>
      {phone?.link && (
        <label className="training-check training-check--long">
          <input type="checkbox" checked={allows} disabled={busy} onChange={(e) => void allow(e.target.checked)} />
          <span>My pictures and logs may also be used to train the camera</span>
        </label>
      )}
      <p role="status">{said && !said.bad && said.text}</p>
      {said?.bad && <Banner tone="bad">{said.text}</Banner>}
      <div className="stack">
        <Link href="/" className="k-btn k-btn--primary">
          Go to Knurl
        </Link>
        <Button disabled={busy} onClick={() => void stop()}>
          Stop
        </Button>
        <Button variant="danger" disabled={busy} onClick={() => void remove()}>
          Stop and delete everything
        </Button>
      </div>
    </>
  );
}

async function afterDelete(): Promise<State> {
  const done = await deleteAndStop();
  if (done === "not-yet") return { is: "not-deleted" };
  if (done === "unknown") return { is: "not-known" };
  return { is: "deleted", copies: done === "deleted-with-copies" };
}

function TryDelete({ onDone }: { onDone: (next: State) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Banner tone="bad">Its pictures and logs aren't deleted yet: the server didn't answer. Try again.</Banner>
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
