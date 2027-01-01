import { BOARD_YES_TEXT } from "@knurl/protocol/board-session";
import { Banner, Button } from "@knurl/ui";
import { ChevronLeft } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Link } from "wouter";
import { CopyLink } from "../components/CopyLink";
import { WhoAndHowLong, WhoElse } from "../components/TrainingAbout";
import { QrCode } from "../components/JoinQr";
import { NotFound } from "../components/NotFound";
import { isInsideApp } from "../insideApp";
import { aboutPhone } from "../sendDarts/aboutPhone";
import { Eye } from "../sendDarts/camera";
import { browserCupboard, type PictureLabel } from "../sendDarts/kept";
import { Photos } from "../sendDarts/Photos";
import { PHOTOS, SendDarts as Store, sessionsThere, type SessionThere } from "../sendDarts/session";
import { cameraWasOn, Throwing } from "../sendDarts/Throwing";
import { deleteQuestion, troubleText, untilText, whatOf, yesProblem } from "../sendDarts/words";
import { fromCookie, keyForSession, tokenIn } from "../training/link";
import { offKey, saidWithNames, savedKey, sendsDarts } from "../training/phone";
import { askTraining, TrainingError, trainingExists } from "../training/trainingApi";
import { allCopiesStay, useWhoSees, type Ai } from "../training/whoSees";
import { dartsUrl } from "./DartsLink";
import "../components/training-ask.css";
import "./training.css";
import "./send-darts.css";

type View =
  | { is: "opening" | "no-training" | "closed" | "no-link" | "no" | "session" }
  | { is: "on-a-pc" | "asks" | "before"; token: string }
  /** What this phone sent before. `token`: of a link with which it can send another board. */
  | { is: "there"; sessions: SessionThere[]; key: string; token: string | null }
  | { is: "go-on" }
  /** `ais`: who can still have copies, for each yes of what was deleted. */
  | { is: "deleted"; ais: Ai[] };

/** The time, as often as something here depends on it. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const isOnAPc = () => matchMedia("(hover: hover) and (pointer: fine)").matches;

/** The phone's key, also when the browser only still has its cookie. Nothing is made here. */
async function keyThere(): Promise<string | null> {
  if (!savedKey() && !offKey()) await fromCookie().catch(() => undefined);
  return savedKey()?.key ?? offKey()?.key ?? null;
}

/** What this page is for now. Asking uses nothing of the link up. */
async function look(store: Store): Promise<View> {
  const token = tokenIn(location.hash);
  const session = await store.open().catch(() => null);
  if (session) return { is: session.step === "sent" ? "session" : "go-on" };
  if (!(await trainingExists().catch(() => true))) return { is: "no-training" };
  const works =
    token !== null &&
    (await askTraining({ link: token }, "GET", "/sessions/open").then(
      () => true,
      // Without an answer nobody knows. The page can still be read, and says it after a yes.
      (e: unknown) => !(e instanceof TrainingError && e.problem === "gone"),
    ));
  const key = await keyThere();
  const sessions = key === null ? [] : await sessionsThere(key).catch(() => []);
  const there = sessions.filter((s) => s.places.length > 0);
  if (key !== null && there.length > 0) return { is: "there", sessions: there, key, token: works ? token : null };
  if (token === null) return { is: "no-link" };
  if (!works) return { is: "closed" };
  return { is: isOnAPc() ? "on-a-pc" : "asks", token };
}

/**
 * /send-darts: for somebody with the owner's link, to send photos of their own board and pictures of their darts in it.
 * Nothing is sent before a yes, and the turns only after they saw them.
 */
export default function SendDarts() {
  const [store] = useState(
    () => new Store({ cupboard: browserCupboard(), key: keyForSession, wasClosed: cameraWasOn, phone: aboutPhone }),
  );
  const [view, setView] = useState<View>({ is: "opening" });
  const [acted, setActed] = useState(0);
  const ai = useWhoSees();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let live = true;
    const open = () => void look(store).then((next) => live && setView(next));
    open();
    const online = () => store.tryAgain();
    window.addEventListener("hashchange", open);
    window.addEventListener("online", online);
    return () => {
      live = false;
      store.stop();
      window.removeEventListener("hashchange", open);
      window.removeEventListener("online", online);
    };
  }, [store]);
  const { session } = useSyncExternalStore(store.subscribe, store.get);
  useEffect(() => sendsDarts(session ? session.until : null), [session]);
  useEffect(() => {
    if (acted > 0) title.current?.focus();
  }, [acted]);
  const go = (next: View) => {
    setView(next);
    setActed((n) => n + 1);
  };
  const again = () => void look(store).then(go);

  const page = (name: string, ...children: ReactNode[]) => (
    <main className="phone training training-text">
      <h1 className="phone-title" tabIndex={-1} ref={title}>
        {name}
      </h1>
      {...children}
    </main>
  );
  const TITLE = "Send darts from your own board";
  if (ai === undefined) return <main className="phone" aria-busy="true" />;
  switch (view.is) {
    case "opening":
      return <main className="phone" aria-busy="true" />;
    case "no-training":
      return <NotFound />;
    case "closed":
      return page(TITLE, <p key="text">This isn't open now. Ask who sent you the link.</p>);
    case "no-link":
      return page(TITLE, <p key="text">You need a link for this page. Ask the owner of this server.</p>);
    case "no":
      return page(TITLE, <p key="text">No pictures were sent. You can close this page.</p>);
    case "deleted":
      return page(
        "Deleted",
        <p key="text">Everything of it is deleted from the server.</p>,
        <p key="copies">
          The owner can still have copies on a computer. Copies that are fetched automatically go the next time that
          happens. What the camera has already learned stays. {allCopiesStay(view.ais)}
        </p>,
      );
    case "on-a-pc":
      return page(
        "Open this on your phone",
        <QrCode key="qr" url={dartsUrl(view.token)} label="QR code of this page" className="training-link__qr" />,
        <CopyLink key="copy" url={dartsUrl(view.token)} />,
      );
    case "asks":
      return page(
        TITLE,
        <Asks
          key="asks"
          token={view.token}
          ai={ai}
          onYes={() => go({ is: "before", token: view.token })}
          onNo={() => go({ is: "no" })}
        />,
      );
    case "before":
      return page(
        "Have you sent this board before?",
        <Before
          key="before"
          begin={async (before) => {
            await store.begin(view.token, before, { text: BOARD_YES_TEXT, ai });
            if (ai !== null) saidWithNames();
          }}
          onBegun={() => go({ is: "session" })}
          onClosed={() => go({ is: "closed" })}
        />,
      );
    case "there":
      return page(
        "What you sent",
        <There
          key="there"
          sessions={view.sessions}
          token={view.token}
          ai={ai}
          remove={(id) => store.deleteSession(id, view.key)}
          onDeleted={(ais) => go({ is: "deleted", ais })}
          onMore={() => go({ is: "asks", token: view.token! })}
        />,
      );
    case "go-on":
      return session ? (
        page(
          "Go on where you were?",
          <GoOn
            key="go-on"
            store={store}
            onGo={() => {
              // Nobody knows where the phone is now, and a sound needs a press.
              if (session.step === "throw") void store.goTo("stand");
              go({ is: "session" });
            }}
            onStop={() => void store.end().then(again)}
          />,
        )
      ) : (
        <main className="phone" aria-busy="true" />
      );
    case "session":
      return (
        <main className="phone training training-text send-darts">
          <Session store={store} onOver={again} onDeleted={(of) => go({ is: "deleted", ais: [of] })} />
        </main>
      );
  }
}

function Asks({ token, ai, onYes, onNo }: { token: string; ai: Ai; onYes: () => void; onNo: () => void }) {
  const inApp = isInsideApp(navigator.userAgent);
  return (
    <>
      {inApp && (
        <>
          <Banner tone="bad">
            This page is open inside another app, such as WhatsApp. Copy the link, and open it in your own browser, such
            as Safari or Chrome.
          </Banner>
          <CopyLink url={dartsUrl(token)} primary />
        </>
      )}
      <p>
        The camera that counts darts knows few real boards. With pictures of yours it may get better at boards like it.
        We can't promise that.
      </p>
      <ol className="send-parts">
        <li>
          <b>Four photos</b> of the empty board
        </li>
        <li>
          <b>Five turns</b> of three darts. You aim at something each time, but it's fine if you miss
        </li>
      </ol>
      <p>Then you look at the pictures and send them. That's all. You don't have to point out your darts.</p>
      <p>You need a steel-tip board, three darts, and something that holds your phone, such as a tripod.</p>
      <p>
        <b>May these pictures be used to train and test the camera?</b> They go to {location.host}. You or others can
        get in a picture. You see all of them before they're sent, and you can delete them from this server later.
      </p>
      <WhoElse ai={ai} session />
      <details className="training-about">
        <summary>What is saved, who sees it and how long</summary>
        <ul>
          <li>
            <b>Saved:</b> the photos of the empty board, a picture of it before each turn, a picture after each dart and
            sometimes when the light changes, and where the camera says the darts are. Only the square around the board.
          </li>
          <li>
            <b>About this phone:</b> which kind it is, the browser and the system with their versions, whether this page
            is open inside another app, how many cameras it has on the back, which one was used, and how large its
            pictures are and can be. That shows on which phones the camera works well.
          </li>
          <li>
            <b>Not saved:</b> video, sound, names, and the place where a photo was taken.
          </li>
          <WhoAndHowLong ai={ai} session />
          <li>
            <b>When it's sent:</b> a photo when you choose Use this photo, and the pictures of your darts when you
            choose Send these pictures. What is saved about this phone goes with them. Until then it's all only on this
            phone, for at most two days.
          </li>
          <li>
            <b>Are children playing?</b> Ask their parents first.
          </li>
          <li>
            <b>One cookie,</b> only after a Yes: a key with which this phone can delete later. It goes when you delete
            everything, and at the latest a year after the last picture.
          </li>
          <li>
            <b>Opening this page:</b> like most websites, the server notes in its logs which page was opened and from
            which internet address, or a part of it. That also happens before a Yes. No address is kept with the
            pictures.
          </li>
          <li>
            <b>It uses data:</b> up to about 20 MB for one session. Use Wi-Fi if yours is limited.
          </li>
        </ul>
        <p>
          <a href="/privacy" target="_blank" rel="noopener">
            How Knurl handles your data
          </a>
        </p>
      </details>
      <div className="ask-pictures__answers">
        <Button onClick={onYes}>Yes</Button>
        <Button onClick={onNo}>No</Button>
      </div>
    </>
  );
}

function Before({
  begin,
  onBegun,
  onClosed,
}: {
  begin: (before: boolean) => Promise<void>;
  onBegun: () => void;
  onClosed: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [isKnown, setIsKnown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const start = async (before: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      await begin(before);
      onBegun();
    } catch (e) {
      const why = yesProblem(e, navigator.onLine);
      if (why === "closed") return onClosed();
      setProblem(why);
      setBusy(false);
    }
  };
  return (
    <>
      {isKnown ? (
        <p>
          Then the photos aren't needed again. You can throw more turns: a test says more with more darts on the same
          board.
        </p>
      ) : (
        <p>Choose Yes too if it was sent from another phone.</p>
      )}
      {problem && <Banner tone="bad">{problem}</Banner>}
      <div className="ask-pictures__answers">
        {isKnown ? (
          <>
            <Button disabled={busy} onClick={() => void start(true)}>
              Throw five turns
            </Button>
            <Button disabled={busy} onClick={() => setIsKnown(false)}>
              Back
            </Button>
          </>
        ) : (
          <>
            <Button disabled={busy} onClick={() => void start(false)}>
              No
            </Button>
            <Button disabled={busy} onClick={() => setIsKnown(true)}>
              Yes
            </Button>
          </>
        )}
      </div>
    </>
  );
}

function GoOn({ store, onGo, onStop }: { store: Store; onGo: () => void; onStop: () => void }) {
  const { session } = useSyncExternalStore(store.subscribe, store.get);
  const sent = whatOf(session!.sent);
  const turns = store.turnsHere().length;
  const ofTurns = `he pictures of ${turns} ${turns === 1 ? "turn" : "turns"}`;
  const isLate = useNow() > session!.takes;
  return (
    <>
      <p>
        {sent ? `Sent: ${sent}.` : "Nothing was sent yet."}
        {turns > 0 && (sent ? ` Still on this phone: t${ofTurns}.` : ` T${ofTurns} are still on this phone.`)}
      </p>
      {isLate && <p>The time to take pictures is over.</p>}
      <p>
        {isLate
          ? `You can send them until ${untilText(session!.until)}.`
          : `You can take pictures until ${untilText(session!.takes)}, and send them until ${untilText(session!.until)}.`}
      </p>
      <div className="ask-pictures__answers">
        <Button onClick={onGo}>Go on</Button>
        <Button onClick={onStop}>Stop here</Button>
      </div>
    </>
  );
}

/** The parts after each other. */
interface Over {
  store: Store;
  onOver: () => void;
  onDeleted: (ai: Ai) => void;
}
function Session({ store, onOver, onDeleted }: Over) {
  const { session } = useSyncExternalStore(store.subscribe, store.get);
  const [eye] = useState(() => new Eye());
  const now = useNow();
  const step = session?.step;
  // Only what somebody did here, and not how long it lay there.
  useEffect(() => {
    const part = step === "photos" ? "photos" : step === "stand" ? "placing" : step === "look" ? "looking" : null;
    if (!part) return;
    const began = Date.now();
    return () => void store.took(part, Date.now() - began);
  }, [store, step]);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [step]);
  if (!session) return null;
  if (now > session.takes && (step === "photos" || step === "stand" || step === "throw")) return <Late store={store} />;
  switch (session.step) {
    case "photos":
      return (
        <>
          <Sending store={store} />
          <Photos
            key={session.photos}
            {...{ store, eye }}
            nth={session.photos + 1}
            onDone={() => {
              const photos = store.get().session!.photos + 1;
              void store.change({ photos, ...(photos >= PHOTOS && { step: "stand" }) });
            }}
          />
        </>
      );
    case "stand":
    case "throw":
      return (
        <Throwing
          {...{ store, eye }}
          throws={session.step === "throw"}
          onStart={() => void store.goTo("throw")}
          onDone={() => void store.goTo("look")}
          onStop={() => void store.goTo("sent")}
        />
      );
    case "look":
      return <Looking store={store} />;
    case "sent":
      return <End store={store} onOver={onOver} onDeleted={onDeleted} />;
  }
}

/** Nothing can be made any more, and what there is can still be sent. */
function Late({ store }: { store: Store }) {
  const hasTurns = store.get().pictures.some((p) => p.turn > 0 && !p.empty);
  return (
    <>
      <h1 className="phone-title">The time to take pictures is over</h1>
      <p>You could do that for two hours. What you took in that time still counts.</p>
      <Button onClick={() => void store.goTo(hasTurns ? "look" : "sent")}>{hasTurns ? "Look at them" : "Go on"}</Button>
    </>
  );
}

/** When it can help: it also goes by itself after a while. */
function TryAgain({ store }: { store: Store }) {
  const { trouble } = useSyncExternalStore(store.subscribe, store.get);
  if (trouble !== "offline" && trouble !== "refused") return null;
  return <Button onClick={() => store.tryAgain()}>Try again now</Button>;
}

/** Only when something is wrong. */
function Sending({ store }: { store: Store }) {
  const { trouble } = useSyncExternalStore(store.subscribe, store.get);
  return (
    <>
      <p role="status">{trouble && troubleText(trouble, store.goesAt())}</p>
      <TryAgain store={store} />
    </>
  );
}

function useUrl(store: Store, id: number): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let live = true;
    void store.read(id).then((p) => {
      if (!live || !p) return;
      made = URL.createObjectURL(new Blob([p.jpeg], { type: "image/jpeg" }));
      setUrl(made);
    });
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [store, id]);
  return url;
}

function Looking({ store }: { store: Store }) {
  const { pictures, session, saving } = useSyncExternalStore(store.subscribe, store.get);
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  /** The one that is on the screen: nobody deletes a picture that they haven't seen. */
  const [drawn, setDrawn] = useState<number | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const now = useNow();
  const all = pictures.filter((p) => p.place === null);
  // Without darts in it a turn isn't sent, and then the picture of the empty board before it isn't either.
  const darts = all.filter((p) => !p.empty);
  const turns = [...new Set(darts.map((p) => p.turn))].sort((a, b) => a - b);
  const nameOf = (p: PictureLabel) =>
    `Turn ${p.turn}, ${p.empty ? "the empty board" : `picture ${store.ofTurn(p.turn).indexOf(p) + 1}`}`;
  const shown = all.find((p) => p.id === open);
  useEffect(() => title.current?.focus(), [shown]);
  if (shown) {
    const name = nameOf(shown);
    return (
      <>
        <button type="button" className="link-back link-back--button" onClick={() => setOpen(null)}>
          <ChevronLeft aria-hidden="true" /> Close
        </button>
        <h1 className="phone-title" tabIndex={-1} ref={title}>
          {name}
        </h1>
        <Picture store={store} id={shown.id} alt={name} onDrawn={() => setDrawn(shown.id)} />
        <Button
          variant="danger"
          disabled={drawn !== shown.id}
          onClick={() => {
            setOpen(null);
            void store.remove([shown.id]);
          }}
        >
          Delete this picture
        </Button>
      </>
    );
  }
  if (turns.length === 0 && !saving)
    return (
      <>
        <h1 className="phone-title" tabIndex={-1} ref={title}>
          There are no pictures of your darts
        </h1>
        {store.nextTurn() !== null && now < session!.takes && (
          <Button onClick={() => void store.throwMore()}>Throw again</Button>
        )}
        <Button onClick={() => void store.remove(all.map((p) => p.id)).then(() => store.goTo("sent"))}>
          Stop here
        </Button>
      </>
    );
  return (
    <>
      <div>
        <h1 className="phone-title" tabIndex={-1} ref={title}>
          Take the phone in your hand
        </h1>
        <p>These are all pictures. Is nobody in them? Tap one to see it larger or to delete it.</p>
      </div>
      {turns.map((turn) => (
        <section key={turn} className="stack" aria-label={`Turn ${turn}`}>
          <h2>Turn {turn}</h2>
          {[store.emptyOf(turn), store.ofTurn(turn)].map(
            (some, i) =>
              some.length > 0 && (
                <div key={i} className="send-grid">
                  {some.map((p) => (
                    <button key={p.id} type="button" className="training-thumb" onClick={() => setOpen(p.id)}>
                      <Picture store={store} id={p.id} alt={nameOf(p)} />
                    </button>
                  ))}
                </div>
              ),
          )}
        </section>
      ))}
      <Button
        variant="primary"
        disabled={busy || saving}
        onClick={() => {
          setBusy(true);
          void store.sendTurns();
        }}
      >
        Send these pictures
      </Button>
    </>
  );
}

function Picture({ store, id, alt, onDrawn }: { store: Store; id: number; alt: string; onDrawn?: () => void }) {
  const url = useUrl(store, id);
  return url ? (
    <img src={url} alt={alt} className="send-picture" decoding="async" onLoad={onDrawn} />
  ) : (
    <span className="k-skeleton" role="img" aria-label={`${alt}, loading`} />
  );
}

const MORE_IS_BETTER = "With more darts, a test on your board says more. This is enough too.";

function End({ store, onOver, onDeleted }: Over) {
  const { session, waiting, trouble } = useSyncExternalStore(store.subscribe, store.get);
  const [problem, setProblem] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const isSent = waiting === 0;
  const now = useNow();
  useEffect(() => title.current?.focus(), [isSent]);
  if (!session) return null;
  // Who sees these pictures is what stood before this yes, whatever the owner set since.
  const { ai } = session.told;
  const what = whatOf(session.sent);
  const canThrow = isSent && trouble === null && now < session.takes && store.nextTurn() !== null;
  const remove = async () => {
    if (!confirm(deleteQuestion(session.sent, ai))) return;
    setProblem(false);
    try {
      await store.deleteSession(session.id, session.key);
      onDeleted(ai);
    } catch {
      setProblem(true);
    }
  };
  return (
    <>
      <h1 className="phone-title" tabIndex={-1} ref={title}>
        {trouble === "held"
          ? "Not deleted yet"
          : !isSent
            ? "Sending your pictures"
            : what
              ? "Sent. Thank you"
              : "Nothing was sent"}
      </h1>
      <p role="status">
        {trouble
          ? troubleText(trouble, store.goesAt())
          : !isSent && `${waiting} ${waiting === 1 ? "picture" : "pictures"} to go. Keep this page open.`}
      </p>
      <TryAgain store={store} />
      {trouble === "held" && <Button onClick={() => void store.sendAfterAll()}>Send the rest after all</Button>}
      {what && (
        <p>
          <b>{what.charAt(0).toUpperCase() + what.slice(1)}.</b>
        </p>
      )}
      {isSent && what && (
        <p>
          {ai === null ? "The darts in them are marked, and then they" : "An AI service marks the darts. Then they"} can
          be used to train the camera or to test it. They're deleted from this server after a year.
        </p>
      )}
      {canThrow && (
        <>
          <p>
            <b>Five more turns?</b> {MORE_IS_BETTER}
          </p>
          <Button onClick={() => void store.throwMore()}>Throw five more</Button>
        </>
      )}
      {what && (
        <>
          <Button variant="danger" onClick={() => void remove()}>
            Delete it from this server
          </Button>
          <p>To delete it later, open the link again on this phone, in this browser.</p>
        </>
      )}
      {problem && <Banner tone="bad">That didn't work, so it may still be there. Try again.</Banner>}
      {!what && isSent && <Button onClick={() => void store.end().then(onOver)}>Close this session</Button>}
      {savedKey() && (
        <p>
          This phone also saves pictures in games. <Link href="/training/phone">What it sent then</Link> isn't deleted
          here.
        </p>
      )}
    </>
  );
}

function There({
  sessions,
  token,
  ai,
  remove,
  onDeleted,
  onMore,
}: {
  sessions: SessionThere[];
  token: string | null;
  ai: Ai;
  remove: (id: string) => Promise<void>;
  onDeleted: (ais: Ai[]) => void;
  onMore: () => void;
}) {
  const [left, setLeft] = useState(sessions);
  const [problem, setProblem] = useState(false);
  // What stood before each yes, whatever the owner set since.
  const aiOf = (s: SessionThere): Ai => (s.ai === undefined ? ai : s.ai);
  const act = async (s: SessionThere) => {
    if (!confirm(deleteQuestion(s.places, aiOf(s)))) return;
    setProblem(false);
    try {
      await remove(s.id);
      const rest = left.filter((other) => other.id !== s.id);
      setLeft(rest);
      if (rest.length === 0) onDeleted(sessions.map(aiOf));
    } catch {
      setProblem(true);
    }
  };
  return (
    <>
      {left.map((s) => (
        <article key={s.id} className="training-block">
          <div className="training-block__text">
            <h2>{untilText(s.began)}</h2>
            <p>{whatOf(s.places) ?? "A picture of the empty board"}</p>
          </div>
          <div className="training-block__actions">
            <Button
              variant="danger"
              aria-label={`Delete what you sent on ${untilText(s.began)}`}
              onClick={() => void act(s)}
            >
              Delete
            </Button>
          </div>
        </article>
      ))}
      {problem && <Banner tone="bad">That didn't work, so it may still be there. Try again.</Banner>}
      <p>
        They're deleted from this server after a year, or when you delete them here. {allCopiesStay(left.map(aiOf))}
      </p>
      {token && <Button onClick={onMore}>Send another board</Button>}
    </>
  );
}
