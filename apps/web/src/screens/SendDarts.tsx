import { Banner, Button } from "@knurl/ui";
import { ChevronLeft } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Link } from "wouter";
import { CopyLink } from "../components/CopyLink";
import { QrCode } from "../components/JoinQr";
import { NotFound } from "../components/NotFound";
import { isInsideApp } from "../insideApp";
import { Eye } from "../sendDarts/camera";
import { browserCupboard, type PictureLabel } from "../sendDarts/kept";
import { Photos } from "../sendDarts/Photos";
import { PHOTOS, SendDarts as Store, sessionsThere, TURNS, type SessionThere } from "../sendDarts/session";
import { cameraWasOn, Throwing } from "../sendDarts/Throwing";
import { deleteQuestion, TROUBLE, untilText, whatOf, yesProblem } from "../sendDarts/words";
import { fromCookie, keyForSession, tokenIn } from "../training/link";
import { offKey, savedKey, sendsDarts } from "../training/phone";
import { askTraining, TrainingError, trainingExists } from "../training/trainingApi";
import { dartsUrl } from "./DartsLink";
import "../components/training-ask.css";
import "./training.css";
import "./send-darts.css";

/** Pointing out the darts comes with the next version: until then nothing promises it. */
const CAN_POINT_OUT = false;
const MOST_TURNS = 20;

type View =
  | { is: "opening" | "no-training" | "closed" | "no-link" | "no" | "session" }
  | { is: "on-a-pc" | "asks" | "before"; token: string }
  /** What this phone sent before. `token`: of a link with which it can send another board. */
  | { is: "there"; sessions: SessionThere[]; key: string; token: string | null }
  | { is: "go-on" }
  | { is: "deleted" };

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
    () => new Store({ cupboard: browserCupboard(), key: keyForSession, wasClosed: cameraWasOn }),
  );
  const [view, setView] = useState<View>({ is: "opening" });
  const [acted, setActed] = useState(0);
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
          happens. What the camera has already learned stays.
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
          onYes={() => go({ is: "before", token: view.token })}
          onNo={() => go({ is: "no" })}
        />,
      );
    case "before":
      return page(
        "Have you sent this board before?",
        <Before
          key="before"
          begin={(before) => store.begin(view.token, before)}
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
          remove={(id) => store.deleteSession(id, view.key)}
          onDeleted={() => go({ is: "deleted" })}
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
          <Session store={store} onOver={again} onDeleted={() => go({ is: "deleted" })} />
        </main>
      );
  }
}

function Asks({ token, onYes, onNo }: { token: string; onYes: () => void; onNo: () => void }) {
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
          <b>Five turns</b> of three darts. It doesn't matter where they land
        </li>
        {CAN_POINT_OUT && (
          <li>
            <b>Point out each dart</b> in the pictures, on your phone
          </li>
        )}
      </ol>
      {CAN_POINT_OUT && (
        <p>The third part matters most: without it we can hardly use your darts. You can do it up to two days later.</p>
      )}
      <p>You need a steel-tip board, three darts, and something that holds your phone, such as a tripod.</p>
      <p>
        <b>May these pictures be used to train and test the camera?</b> They go to {location.host}. You or others can
        get in a picture. You see all of them before they're sent, and you can delete everything later.
      </p>
      <details className="training-about">
        <summary>What is saved, who sees it and how long</summary>
        <ul>
          <li>
            <b>Saved:</b> the photos of the empty board, a picture after each dart and sometimes when the light changes,
            and where {CAN_POINT_OUT ? "you and the camera say" : "the camera says"} the darts are. Only the square
            around the board.
          </li>
          <li>
            <b>Not saved:</b> video, sound, names, and the place where a photo was taken.
          </li>
          <li>
            <b>What for:</b> to train and test the camera model that counts the darts. The pictures are looked at first.
            Those with a person in them aren't used.
          </li>
          <li>
            <b>When it's sent:</b> a photo when you choose Use this photo, and the pictures of your darts when you
            choose Send these pictures. Until then they're only on this phone, for at most two days.
          </li>
          <li>
            <b>Who sees it:</b> the owner of this server. The pictures aren't published. The trained camera model is.
          </li>
          <li>
            <b>How long:</b> a year, or until you delete them. What the camera has learned by then stays.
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
        <p>Also when that was with another phone.</p>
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
  const { session, pictures } = useSyncExternalStore(store.subscribe, store.get);
  const sent = whatOf(session!.sent);
  const turns = new Set(pictures.filter((p) => p.turn > 0 && p.place === null).map((p) => p.turn)).size;
  const isLate = useNow() > session!.takes;
  return (
    <>
      <p>
        {sent ? `Sent: ${sent}.` : "Nothing was sent yet."}
        {turns > 0 && ` On this phone, and not sent: the pictures of ${turns} ${turns === 1 ? "turn" : "turns"}.`}
      </p>
      {isLate && turns === 0 && <p>The time to take pictures is over.</p>}
      <p>
        You can do this until {untilText(isLate ? session!.until : session!.takes)}, on this phone and in this browser.
      </p>
      <div className="ask-pictures__answers">
        <Button onClick={onGo}>Go on</Button>
        <Button onClick={onStop}>Stop here</Button>
      </div>
    </>
  );
}

/** The parts after each other. */
function Session({ store, onOver, onDeleted }: { store: Store; onOver: () => void; onDeleted: () => void }) {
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
  const hasTurns = store.get().pictures.some((p) => p.turn > 0);
  return (
    <>
      <h1 className="phone-title">The time to take pictures is over</h1>
      <Button onClick={() => void store.goTo(hasTurns ? "look" : "sent")}>{hasTurns ? "Look at them" : "Go on"}</Button>
    </>
  );
}

/** Only when something is wrong. */
function Sending({ store }: { store: Store }) {
  const { trouble } = useSyncExternalStore(store.subscribe, store.get);
  return <p role="status">{trouble && TROUBLE[trouble]}</p>;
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
  const { pictures, session } = useSyncExternalStore(store.subscribe, store.get);
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const all = pictures.filter((p) => p.place === null);
  const turns = [...new Set(all.filter((p) => p.turn > 0).map((p) => p.turn))].sort((a, b) => a - b);
  const groups: [string, PictureLabel[]][] = [
    ["The empty board", all.filter((p) => p.turn === 0)],
    ...turns.map((turn): [string, PictureLabel[]] => [`Turn ${turn}`, all.filter((p) => p.turn === turn)]),
  ];
  const shown = all.find((p) => p.id === open);
  useEffect(() => title.current?.focus(), [shown]);
  if (shown) {
    const name = `${shown.turn === 0 ? "The empty board" : `Turn ${shown.turn}`}, picture ${groups.find(([, g]) => g.includes(shown))![1].indexOf(shown) + 1}`;
    return (
      <>
        <button type="button" className="link-back link-back--button" onClick={() => setOpen(null)}>
          <ChevronLeft aria-hidden="true" /> Close
        </button>
        <h1 className="phone-title" tabIndex={-1} ref={title}>
          {name}
        </h1>
        <Picture store={store} id={shown.id} alt={name} />
        <Button
          variant="danger"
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
  if (turns.length === 0)
    return (
      <>
        <h1 className="phone-title" tabIndex={-1} ref={title}>
          There are no pictures of your darts
        </h1>
        {session!.turns < MOST_TURNS && (
          <Button onClick={() => void store.change({ step: "stand", turn: 1, turns: TURNS })}>Throw again</Button>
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
        <p>These are all pictures. Is nobody in them?</p>
      </div>
      {groups.map(
        ([name, some]) =>
          some.length > 0 && (
            <section key={name} className="stack" aria-label={name}>
              <h2>{name}</h2>
              <div className="send-grid">
                {some.map((p, i) => (
                  <button key={p.id} type="button" className="training-thumb" onClick={() => setOpen(p.id)}>
                    <Picture store={store} id={p.id} alt={`${name}, picture ${i + 1}`} />
                  </button>
                ))}
              </div>
            </section>
          ),
      )}
      <Button
        variant="primary"
        disabled={busy}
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

function Picture({ store, id, alt }: { store: Store; id: number; alt: string }) {
  const url = useUrl(store, id);
  return url ? (
    <img src={url} alt={alt} className="send-picture" decoding="async" />
  ) : (
    <span className="k-skeleton" role="img" aria-label={`${alt}, loading`} />
  );
}

const MORE_IS_BETTER = "With more darts, a test on your board says more. This is enough too.";

function End({ store, onOver, onDeleted }: { store: Store; onOver: () => void; onDeleted: () => void }) {
  const { session, waiting, trouble } = useSyncExternalStore(store.subscribe, store.get);
  const [problem, setProblem] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const isSent = waiting === 0;
  const now = useNow();
  useEffect(() => title.current?.focus(), [isSent]);
  if (!session) return null;
  const what = whatOf(session.sent);
  const canThrow = isSent && trouble === null && now < session.takes && session.turns < MOST_TURNS;
  const remove = async () => {
    if (!confirm(deleteQuestion(session.sent))) return;
    setProblem(false);
    try {
      await store.deleteSession(session.id, session.key);
      onDeleted();
    } catch {
      setProblem(true);
    }
  };
  return (
    <>
      <h1 className="phone-title" tabIndex={-1} ref={title}>
        {!isSent ? "Sending your pictures" : what ? "Sent. Thank you" : "Nothing was sent"}
      </h1>
      <p role="status">
        {trouble
          ? TROUBLE[trouble]
          : !isSent && `${waiting} ${waiting === 1 ? "picture" : "pictures"} to go. Keep this page open.`}
      </p>
      {trouble === "offline" && <Button onClick={() => store.tryAgain()}>Try again now</Button>}
      {what && (
        <p>
          <b>{what.charAt(0).toUpperCase() + what.slice(1)}.</b>
        </p>
      )}
      {isSent && what && (
        <p>
          Somebody checks them first. Then they can be used to train the camera or to test it. They're deleted after a
          year.
        </p>
      )}
      {canThrow && (
        <>
          <p>
            <b>Five more turns?</b> {MORE_IS_BETTER}
          </p>
          <Button
            onClick={() => {
              const turn = Math.max(session.turn, session.turns + 1);
              void store.change({ step: "stand", turn, turns: Math.min(MOST_TURNS, turn + TURNS - 1) });
            }}
          >
            Throw five more
          </Button>
        </>
      )}
      {what && (
        <>
          <Button variant="danger" onClick={() => void remove()}>
            Delete everything I sent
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
  remove,
  onDeleted,
  onMore,
}: {
  sessions: SessionThere[];
  token: string | null;
  remove: (id: string) => Promise<void>;
  onDeleted: () => void;
  onMore: () => void;
}) {
  const [left, setLeft] = useState(sessions);
  const [problem, setProblem] = useState(false);
  const act = async (s: SessionThere) => {
    if (!confirm(deleteQuestion(s.places))) return;
    setProblem(false);
    try {
      await remove(s.id);
      const rest = left.filter((other) => other.id !== s.id);
      setLeft(rest);
      if (rest.length === 0) onDeleted();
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
      <p>They're deleted after a year, or when you delete them here.</p>
      {token && <Button onClick={onMore}>Send another board</Button>}
    </>
  );
}
