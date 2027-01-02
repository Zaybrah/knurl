import { Banner, Button } from "@knurl/ui";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { NotFound } from "../components/NotFound";
import { Seg } from "../components/Seg";
import {
  askTraining,
  TrainingError,
  trainingExists,
  type TrainingEvening,
  type TrainingOverview,
  type TrainingPhone,
} from "../training/trainingApi";
import { savedKey, turnedOff, type TrainingKey } from "../training/phone";
import { LinkError, linkProblem, stopPhone, turnOnByCode } from "../training/link";
import { DartsLink } from "./DartsLink";
import { TrainingLink } from "./TrainingLink";
import { TrainingPictures } from "./TrainingPictures";
import { copiesStay, type Ai } from "../training/whoSees";
import {
  aiLines,
  codeProblem,
  diskText,
  eveningMeta,
  eveningTitle,
  has,
  outcome,
  phoneAiLine,
  phoneName,
  phoneText,
  question,
  gamePhoneLines,
  sessionPhoneLine,
  spaceText,
  storageWarning,
  testPhonesText,
  USED,
  visitorsSpaceText,
} from "../training/words";
import "./training.css";

const asTrainingError = (e: unknown) => (e instanceof TrainingError ? e : new TrainingError("failed"));

/**
 * /training: for the owner of this server, to turn on phones that save pictures for training the camera model, and to
 * download and delete those. Nothing links to it. The code is only kept in memory.
 */
export default function Training() {
  const [exists, setExists] = useState<boolean | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [overview, setOverview] = useState<TrainingOverview | null>(null);
  const [phone, setPhone] = useState(savedKey);
  useEffect(() => {
    let live = true;
    trainingExists().then(
      (e) => live && setExists(e),
      // Not known: then the form says that there is no connection.
      () => live && setExists(true),
    );
    // It may have been removed here in the meantime, or the code was changed.
    const mine = savedKey();
    if (mine)
      askTraining({ key: mine.key }, "GET", "/phone").catch((e: unknown) => {
        if (asTrainingError(e).problem !== "code") return;
        turnedOff(mine, { removed: true });
        if (live) setPhone(null);
      });
    return () => {
      live = false;
    };
  }, []);

  const lock = () => {
    setCode(null);
    setOverview(null);
  };
  /** Another form, without what was typed in it. */
  const [form, setForm] = useState(0);
  useEffect(() => {
    // Some browsers keep the whole page in memory for when someone comes back. Then the code must not be in it.
    const leave = () =>
      flushSync(() => {
        lock();
        setForm((n) => n + 1);
      });
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, []);

  const [view, setView] = useTrainingView();
  /** The evening whose pictures were open last: that is where people come back. */
  const [looked, setLooked] = useState<string | null>(null);
  const [part, setPart] = useState<Part>("own");

  if (exists === null) return <main className="phone" aria-busy="true" />;
  if (!exists) return <NotFound />;
  const known = code !== null && overview !== null;
  const take = (next: TrainingOverview) => {
    setOverview(next);
    // Removed in the list below, or from somewhere else.
    const phones = [...next.phones, ...(next.visitors?.phones ?? [])];
    if (phone && !phones.some((p) => p.id === phone.id && p.on)) {
      turnedOff(phone, { removed: true });
      setPhone(null);
    }
  };
  if (known && view.evening)
    return (
      <main className="phone training">
        <TrainingPictures
          key={view.evening}
          code={code}
          evening={view.evening}
          picture={view.picture ?? null}
          onOpen={(picture, instead) => setView({ evening: view.evening!, picture }, instead)}
          onBack={(steps = 1) => history.go(-steps)}
          onChanged={() => {
            askTraining<TrainingOverview>({ code }, "GET").then(take, () => undefined);
          }}
          onLocked={lock}
        />
      </main>
    );
  const thisPhone = (
    <ThisPhone
      phone={phone}
      ai={overview?.ai ?? null}
      code={known ? code : null}
      onChange={(next, after) => {
        setPhone(next);
        if (after) setOverview(after);
      }}
    />
  );
  return (
    <main className="phone training">
      <h1 className="phone-title">Training pictures and logs</h1>
      {(known || phone) && thisPhone}
      {known ? (
        <Overview
          code={code}
          overview={overview}
          phone={phone}
          part={overview.visitors ? part : "own"}
          onPart={setPart}
          onChange={take}
          from={looked}
          onLook={(evening) => {
            setLooked(evening);
            setView({ evening });
          }}
          onLocked={lock}
        />
      ) : (
        <CodeForm
          key={form}
          onOpen={(c, o) => {
            setCode(c);
            setOverview(o);
          }}
        />
      )}
    </main>
  );
}

interface View {
  evening?: string;
  picture?: string;
}

/**
 * Which evening and picture are open, in the browser's history, so that its Back button goes back one step. Not in the
 * address: after a reload the code is asked for first anyway.
 */
function useTrainingView() {
  const [view, setView] = useState<View>({});
  useEffect(() => {
    // From before a reload.
    history.replaceState(null, "");
    const onPop = (e: PopStateEvent) => setView((e.state as { training?: View } | null)?.training ?? {});
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const show = (next: View, instead = false) => {
    if (instead) history.replaceState({ training: next }, "");
    else history.pushState({ training: next }, "");
    setView(next);
    if (!instead) window.scrollTo(0, 0);
  };
  return [view, show] as const;
}

function CodeForm({ onOpen }: { onOpen: (code: string, overview: TrainingOverview) => void }) {
  const [code, setCode] = useState("");
  const [shown, setShown] = useState(false);
  const [state, setState] = useState<{ busy: boolean; problem: TrainingError | null }>({ busy: false, problem: null });
  const open = (e: FormEvent) => {
    e.preventDefault();
    const typed = code.trim();
    setState({ busy: true, problem: null });
    askTraining<TrainingOverview>({ code: typed }, "GET").then(
      (o) => onOpen(typed, o),
      (err: unknown) => setState({ busy: false, problem: asTrainingError(err) }),
    );
  };
  return (
    <form className="stack training-text" onSubmit={open}>
      <p>Enter your private code to see the pictures or to turn on a phone.</p>
      <label className="label" htmlFor="training-code">
        Private code
      </label>
      <input
        id="training-code"
        className="input"
        type={shown ? "text" : "password"}
        value={code}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        onChange={(e) => setCode(e.target.value)}
      />
      <label className="training-check">
        <input type="checkbox" checked={shown} onChange={(e) => setShown(e.target.checked)} /> Show code
      </label>
      {state.problem && <Banner tone="bad">{codeProblem(state.problem)}</Banner>}
      <Button type="submit" variant="primary" disabled={state.busy || code.trim() === ""}>
        Continue
      </Button>
    </form>
  );
}

function ThisPhone({
  phone,
  code,
  ai,
  onChange,
}: {
  phone: TrainingKey | null;
  ai: Ai;
  /** Null before it was entered: turning off needs none. */
  code: string | null;
  onChange: (phone: TrainingKey | null, overview: TrainingOverview | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const change = async (work: () => Promise<TrainingKey | null>) => {
    setBusy(true);
    setProblem(null);
    try {
      const next = await work();
      const overview = code === null ? null : await askTraining<TrainingOverview>({ code }, "GET").catch(() => null);
      onChange(next, overview);
    } catch (e) {
      setProblem(e instanceof LinkError ? linkProblem(e, true) : "That didn't work. Nothing was changed. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const turnOn = () => change(() => turnOnByCode(code!));
  const turnOff = () => {
    if (
      !confirm("Turn off for this phone? What hasn't been sent is deleted. What was already sent stays on the server.")
    )
      return;
    void change(async () => {
      await stopPhone();
      return null;
    });
  };
  // With a mouse it's a PC: that has no camera that looks at a board.
  if (!phone && matchMedia("(hover: hover) and (pointer: fine)").matches)
    return (
      <section className="stack training-text">
        <h2>Turn on a phone</h2>
        <p>Open this page on the phone that should save pictures, and turn it on there.</p>
      </section>
    );
  return (
    <section className="stack training-text">
      <h2>This phone</h2>
      {phone ? (
        <>
          <p>
            {phone.saving
              ? `This phone is on. It saves pictures${phone.logs ? " and its camera log" : ""} during games.`
              : "This phone is set up, but saving is off under Camera settings."}
          </p>
          <Button onClick={turnOff} disabled={busy}>
            Turn off for this phone
          </Button>
        </>
      ) : (
        <>
          <p>While this is on, this phone saves pictures of the board and its camera log during games.</p>
          <ul>
            <li>
              <b>People can get in a picture:</b> an arm, a hand or a face. If the phone can't find the board, it may
              save the whole middle of its view, with more of the room in it: at most 5 times an hour.
            </li>
            <li>
              <b>The pictures and logs go to this server.</b> They are only for training and testing the camera model.{" "}
              {ai
                ? `An AI service can look at them too: then they also go to ${ai}.`
                : "You decide who else sees them."}
            </li>
            <li>
              <b>They stay on this server until you delete them.</b> You can stop and delete at any time, under Camera
              settings or on this page.
            </li>
          </ul>
          <p>
            <b>Tell the people you play with.</b> The TV shows it too. Reload the TV page once before the first game, or
            it may not show that pictures are saved.
          </p>
          <Button variant="primary" onClick={() => void turnOn()} disabled={busy}>
            Turn on for this phone
          </Button>
        </>
      )}
      {problem && <Banner tone="bad">{problem}</Banner>}
    </section>
  );
}

/** Not one that is off, of which only a copy may be left: there is nothing to do with it here. */
const listed = ({ phones }: TrainingOverview) => phones.filter((p) => p.on || has(p));

/** What was turned on with the code or a link, or what visitors turned on themselves. */
type Part = "own" | "visitors";
/** The list as if there were only this part. */
const partOf = (o: TrainingOverview, part: Part): TrainingOverview => {
  if (part === "own") return o;
  const { evenings, phones, used, max } = o.visitors ?? { evenings: [], phones: [], used: 0, max: 0 };
  // The newest first: there can be many, and only a few show.
  return { ...o, evenings, used, max, phones: [...phones].sort((a, b) => b.addedAt - a.addedAt) };
};
const VISITORS_SHOWN = 10;

/** Where the focus goes after something was deleted. */
type FocusOn = { list: "evenings" | "phones" | "everything"; index: number };

function Overview({
  code,
  overview: all,
  phone,
  part,
  onPart,
  from,
  onChange,
  onLook,
  onLocked,
}: {
  code: string;
  overview: TrainingOverview;
  phone: TrainingKey | null;
  part: Part;
  onPart: (part: Part) => void;
  from: string | null;
  onChange: (overview: TrainingOverview) => void;
  onLook: (evening: string) => void;
  onLocked: () => void;
}) {
  const [allPhones, setAllPhones] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad: boolean; stale?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  /** The evening whose file is being made, or "all". */
  const [preparing, setPreparing] = useState<string | null>(null);
  /** An evening or a phone whose "only for testing" is being saved: it shows at once, and goes back when that fails. */
  const [marking, setMarking] = useState<string | number | null>(null);
  const say = useCallback((text: string) => setSaid({ text, bad: false }), []);
  const [focus, setFocus] = useState<FocusOn | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const [now] = useState(() => Date.now());
  const overview = partOf(all, part);
  const ofVisitors = part === "visitors";
  const unseen = all.visitors?.evenings.filter((e) => e.use === "not-yet").length ?? 0;
  const warning = ofVisitors ? null : storageWarning(overview);
  /** For everything at once: without this the server takes it for everything from the owner's phones. */
  const whose = ofVisitors ? "?whose=visitors" : "";
  const refresh = async () => {
    const next = await askTraining<TrainingOverview>({ code }, "GET");
    onChange(next);
    return next;
  };

  useEffect(() => {
    if (from) page.current!.querySelector<HTMLElement>(`[data-look="${from}"]`)?.focus();
  }, [from]);
  useEffect(() => {
    if (!focus) return;
    const heads = page.current!.querySelectorAll<HTMLElement>(`[data-list="${focus.list}"] article h3`);
    const next = heads[Math.min(focus.index, heads.length - 1)];
    (next ?? page.current!.querySelector<HTMLElement>(`[data-list="${focus.list}"] h2`))?.focus();
  }, [focus]);
  // It lies over the page, so it goes again. What went wrong stays.
  useEffect(() => {
    if (!said || said.bad) return;
    const gone = setTimeout(() => setSaid(null), said.text.length > 60 ? 10_000 : 5000);
    return () => clearTimeout(gone);
  }, [said]);
  // A download goes on by itself; when someone comes back to the page, it is up to date.
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === "visible") refresh().catch(() => undefined);
    };
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", look);
    };
  });

  /** Fetches the list after something was done. Without it the page still shows how it was. */
  const showResult = async (text: string, bad: boolean, stale: string) => {
    try {
      await refresh();
      setSaid({ text, bad });
      return true;
    } catch (e) {
      if (asTrainingError(e).problem === "code") onLocked();
      else setSaid({ text: stale, bad: true, stale: true });
      return false;
    }
  };
  const act = async (
    work: () => Promise<unknown>,
    done: string | (() => string),
    what: "deleted" | "changed",
    then?: FocusOn,
  ) => {
    setBusy(true);
    setSaid(null);
    try {
      try {
        await work();
      } catch (e) {
        const { problem } = asTrainingError(e);
        if (problem === "code") return onLocked();
        if (problem !== "offline") return setSaid({ text: outcome.refused(what), bad: true });
        await showResult(outcome.unknown(what), true, outcome.unknown(what));
        return;
      }
      const text = typeof done === "string" ? done : done();
      if ((await showResult(text, false, outcome.stale(text || "Done."))) && then) setFocus({ ...then });
    } finally {
      setMarking(null);
      setBusy(false);
    }
  };
  /**
   * `ask`: the question about what is there now, or null when it is gone. The list on the page can be from a while ago,
   * and nobody should delete more than the question says.
   */
  const remove = async (
    ask: (now: TrainingOverview) => { question: string; then: FocusOn } | null,
    path: string,
    done = "Deleted.",
  ) => {
    setBusy(true);
    setSaid(null);
    let now: ReturnType<typeof ask>;
    try {
      now = ask(partOf(await refresh(), part));
    } catch (e) {
      if (asTrainingError(e).problem === "code") return onLocked();
      return setSaid({ text: outcome.refused("deleted"), bad: true });
    } finally {
      setBusy(false);
    }
    if (!now) return setSaid({ text: outcome.already, bad: false });
    if (confirm(now.question)) await act(() => askTraining({ code }, "DELETE", path), done, "deleted", now.then);
  };
  const removeEvening = (id: string) =>
    remove((o) => {
      const index = o.evenings.findIndex((e) => e.id === id);
      const e = o.evenings[index];
      return e ? { question: question.evening(e, Date.now()), then: { list: "evenings", index } } : null;
    }, `/evenings/${id}`);
  const removeOfPhone = (id: number, what: "phone" | "pictures") =>
    remove(
      (o) => {
        const index = listed(o).findIndex((p) => p.id === id);
        const p = listed(o)[index];
        if (!p || (what === "phone" ? !p.on : !has(p))) return null;
        const about = { now: Date.now(), own: id === phone?.id, evenings: o.evenings, phones: o.phones };
        const text = what === "phone" ? question.removePhone(p, about) : question.phone(p, about);
        return { question: text, then: { list: "phones", index } };
      },
      what === "phone" ? `/phones/${id}` : `/phones/${id}/pictures`,
      what === "phone" ? "Phone removed." : "Deleted.",
    );
  const removeEverything = () =>
    remove(
      (o) =>
        o.evenings.length > 0
          ? { question: question.everything(o.evenings), then: { list: "evenings", index: 0 } }
          : null,
      `/pictures${whose}`,
    );
  /** It counts for everything of that phone, also from before. A download that someone has already doesn't change. */
  const markPhone = (p: TrainingPhone) => {
    const strict = !p.strict;
    setMarking(p.id);
    const had = overview.evenings.some((e) => e.phones.includes(p.id) && e.downloaded !== "no");
    const late =
      strict && p.allows && had
        ? " This phone is still for training in your earlier downloads. Download those evenings again."
        : "";
    const save = () => askTraining({ code }, "PATCH", `/phones/${p.id}`, { testOnly: strict });
    void act(save, `Saved.${late}`, "changed");
  };
  const download = async (id: string) => {
    setPreparing(id);
    setSaid(null);
    try {
      const path = id === "all" ? `/download${whose}` : `/evenings/${id}/download`;
      const { url } = await askTraining<{ url: string }>({ code }, "POST", path);
      // The browser fetches it itself, so a large file doesn't have to fit in this page's memory.
      location.assign(url);
      for (let i = 0; i < 5; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        await refresh().catch(() => undefined);
      }
    } catch (e) {
      const { problem } = asTrainingError(e);
      if (problem === "code") return onLocked();
      const text =
        problem === "too-large"
          ? "That's too much for one file. Download the evenings one by one."
          : "The file couldn't be made. Try again.";
      setSaid({ text, bad: true });
    } finally {
      setPreparing(null);
    }
  };
  const downloadButton = (id: string, label: string, name?: string) => (
    <Button onClick={() => void download(id)} disabled={busy || preparing !== null} aria-label={name}>
      {preparing === id ? "Getting the file ready…" : label}
    </Button>
  );

  const evening = (e: TrainingEvening) => {
    const { line, download: downloaded } = eveningMeta(e);
    const title = eveningTitle(e, now);
    const aboutPhone = e.session && sessionPhoneLine(e.session);
    return (
      <article key={e.id} className="training-block" data-testid="training-evening">
        <div className="training-block__text">
          <h3 tabIndex={-1}>{title}</h3>
          <p>{line}</p>
          {aboutPhone && <p>{aboutPhone}</p>}
          {gamePhoneLines(e).map((text) => (
            <p key={text}>{text}</p>
          ))}
          {downloaded && <p className="muted">{downloaded}</p>}
          {ofVisitors ? (
            <p>{e.use === "not-yet" ? <b>{USED[e.use]}</b> : USED[e.use!]}</p>
          ) : (
            <label className="training-check">
              <input
                type="checkbox"
                checked={e.testOnly !== (marking === e.id)}
                disabled={busy || e.test}
                onChange={() => {
                  setMarking(e.id);
                  const save = () => askTraining({ code }, "PATCH", `/evenings/${e.id}`, { testOnly: !e.testOnly });
                  void act(save, "Saved.", "changed");
                }}
              />{" "}
              Test only: never train on these
            </label>
          )}
          {e.test && <p className="muted">Scored by hand on a test evening</p>}
          {!ofVisitors && testPhonesText(e) && <p className="muted">{testPhonesText(e)}</p>}
          {all.ai &&
            aiLines(e).map((text) => (
              <p key={text} className="muted">
                {text}
              </p>
            ))}
        </div>
        <div className="training-block__actions">
          {e.pictures > 0 && (
            <Button
              onClick={() => onLook(e.id)}
              data-look={e.id}
              disabled={busy}
              aria-label={`Look at pictures of ${title}`}
            >
              {ofVisitors ? "Look" : "Look at pictures"}
            </Button>
          )}
          {downloadButton(e.id, "Download", `Download ${title}`)}
          <Button
            variant="danger"
            disabled={busy}
            aria-label={`Delete ${title}`}
            onClick={() => void removeEvening(e.id)}
          >
            Delete
          </Button>
        </div>
      </article>
    );
  };

  const phones = listed(overview);
  const phonesShown = ofVisitors && !allPhones ? phones.slice(0, VISITORS_SHOWN) : phones;
  return (
    <div className="stack-lg" ref={page}>
      {all.dartsLink !== undefined && (
        <DartsLink
          {...{ code, link: all.dartsLink, room: all.dartsRoom ?? Infinity, now, busy }}
          act={(work, done) => act(work, done, "changed")}
        />
      )}
      {all.visitors && (
        <Seg
          label="Whose pictures"
          hideLabel
          value={part}
          options={[
            { value: "own", label: "Your phones" },
            { value: "visitors", label: unseen > 0 ? `Visitors · ${unseen}` : "Visitors" },
          ]}
          onChange={(next) => {
            setAllPhones(false);
            setSaid(null);
            onPart(next);
          }}
        />
      )}
      <List name="evenings" title="Evenings">
        <p>{ofVisitors ? visitorsSpaceText(all.visitors!) : `${spaceText(overview)} ${diskText(overview)}`}</p>
        {warning && <Banner tone={warning.tone}>{warning.text}</Banner>}
        {overview.evenings.length === 0 && (
          <p className="muted">
            {ofVisitors
              ? "No pictures from visitors now."
              : "No pictures yet. Turn on a phone, open its camera page and start a game."}
          </p>
        )}
        {overview.evenings.map(evening)}
        {ofVisitors && overview.evenings.length > 0 && (
          <p className="muted">
            Somebody asks to delete a picture? Look for the day and the time. The times are those of this device, so ask
            in which country they played if you don't know.
          </p>
        )}
      </List>
      <List name="phones" title="Phones">
        {!ofVisitors && (
          <TrainingLink
            code={code}
            waits={overview.link}
            added={Math.max(0, ...overview.phones.filter((p) => p.link).map((p) => p.addedAt))}
            now={now}
            busy={busy}
            act={(work, done) => act(work, done, "changed")}
            refresh={refresh}
            say={say}
          />
        )}
        {ofVisitors && phones.length === 0 && <p className="muted">No visitor has turned on a phone.</p>}
        {phonesShown.map((p) => {
          const about = { now, own: p.id === phone?.id, evenings: overview.evenings, phones: overview.phones };
          const text = phoneText(p, about);
          return (
            <article key={p.id} className="training-block" data-testid="training-phone">
              <div className="training-block__text">
                <h3 tabIndex={-1}>{text.title}</h3>
                <p>{text.pictures}</p>
                {text.letter && <p className="muted">{text.letter}</p>}
                {all.ai && phoneAiLine(p) && <p className="muted">{phoneAiLine(p)}</p>}
                {!ofVisitors && (
                  <label className="training-check">
                    <input
                      type="checkbox"
                      checked={p.strict !== (marking === p.id)}
                      disabled={busy}
                      onChange={() => markPhone(p)}
                    />
                    <span>
                      Only for testing: never train on these
                      <span className="k-sr"> ({phoneName(p, about)})</span>
                    </span>
                  </label>
                )}
                {p.link && (
                  <p className="muted">
                    {p.allows
                      ? "Its user also allows training."
                      : "Its user only allows testing, so nothing from it is used for training now."}
                  </p>
                )}
              </div>
              <div className="training-block__actions">
                {p.on && (
                  <Button
                    disabled={busy}
                    aria-label={`Remove phone: ${phoneName(p, about)}`}
                    onClick={() => void removeOfPhone(p.id, "phone")}
                  >
                    Remove phone
                  </Button>
                )}
                {has(p) && (
                  <Button
                    variant="danger"
                    disabled={busy}
                    aria-label={`Delete its ${has(p)}: ${phoneName(p, about)}`}
                    onClick={() => void removeOfPhone(p.id, "pictures")}
                  >
                    Delete its {has(p)}
                  </Button>
                )}
              </div>
            </article>
          );
        })}
        {phonesShown.length < phones.length && (
          <div>
            <Button onClick={() => setAllPhones(true)}>Show all {phones.length}</Button>
          </div>
        )}
      </List>
      {overview.evenings.length > 0 && (
        <List name="everything" title="Everything">
          <div>{downloadButton("all", `Download everything${ofVisitors ? " from visitors" : ""}`)}</div>
          <p className="muted">
            Deleting doesn't remove copies you downloaded, and doesn't undo training that was already done.{" "}
            {copiesStay(all.ai ?? null)}
          </p>
          <div className="training-delete-all">
            <Button variant="danger" disabled={busy} onClick={() => void removeEverything()}>
              Delete everything{ofVisitors && " from visitors"}
            </Button>
          </div>
        </List>
      )}
      <div className="training-said">
        <p role="status" data-testid="training-said">
          {said && !said.bad && said.text}
        </p>
        {said?.bad && (
          <Banner
            tone="bad"
            {...(said.stale && {
              action: {
                label: "Refresh",
                onClick: () => {
                  refresh().then(
                    () => setSaid(null),
                    () => undefined,
                  );
                },
              },
            })}
          >
            {said.text}
          </Banner>
        )}
      </div>
    </div>
  );
}

function List({ name, title, children }: { name: FocusOn["list"]; title: string; children: ReactNode }) {
  return (
    <section className="stack" data-list={name} aria-label={title}>
      <h2 tabIndex={-1}>{title}</h2>
      {children}
    </section>
  );
}
