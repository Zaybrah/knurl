import { Banner, Button } from "@knurl/ui";
import { ChevronLeft } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { askTraining, TrainingError, type EveningPictures, type PictureInfo, type Use } from "../training/trainingApi";
import { useTrainingPicture } from "../training/useTrainingPicture";
import { askFor, eveningTitle, letter, outcome, pictureText, question, scoreText, whyNotFor } from "../training/words";

const AT_FIRST = 24;
const MORE = 96;
/** What the owner can choose for an evening of visitors, once he has looked at it. */
const CHOICES: { use: Use; title: string; text: string }[] = [
  { use: "not-yet", title: "Not yet:", text: "it isn't used." },
  {
    use: "training",
    title: "For training.",
    text: "First delete the pictures with a person in them or a wrong score.",
  },
  {
    use: "testing",
    title: "For testing.",
    text: "First delete the pictures with a person in them. Keep the ones with a wrong score: those are the hard ones.",
  },
];
/** Of a board session there is no score, and a longer one says more as a test. */
const FOR_SESSION: Record<Use, string> = {
  "not-yet": "it isn't used.",
  training: "First delete the pictures with a person in them.",
  testing: "First delete the pictures with a person in them. Best for a board with many turns.",
};
/** How many to show so that this one is among them. */
const upTo = (index: number) => AT_FIRST + MORE * Math.ceil(Math.max(0, index + 1 - AT_FIRST) / MORE);
/** "all", "whole" for those of the whole middle of the view, or a phone's number. */
type Filter = "all" | "whole" | number;

/**
 * The pictures of one evening: to check them for people, and delete single ones. `picture` is the one that is shown
 * large, in place of the grid.
 */
export function TrainingPictures({
  code,
  evening,
  picture,
  onOpen,
  onBack,
  onChanged,
  onLocked,
}: {
  code: string;
  evening: string;
  picture: string | null;
  /** `instead`: in place of the one that is open now, so that Back leads to the grid. */
  onOpen: (picture: string, instead: boolean) => void;
  /** One step: from a picture to the grid, and from the grid to the evenings. Two to leave a picture and the grid. */
  onBack: (steps?: 1 | 2) => void;
  /** Something was deleted, or the owner chose what an evening of visitors is for. */
  onChanged: () => void;
  onLocked: () => void;
}) {
  const [data, setData] = useState<EveningPictures | null>(null);
  const [problem, setProblem] = useState<"load" | "refused" | "unknown" | "came" | "mark" | null>(null);
  /** The list couldn't be fetched again. */
  const [stale, setStale] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [count, setCount] = useState(AT_FIRST);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [now] = useState(() => Date.now());
  const grid = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const last = useRef<string | null>(null);
  const caption = useRef<HTMLParagraphElement>(null);
  /** The picture that is open now, for when a delete is done: someone may have gone back meanwhile. */
  const shows = useRef<string | null | undefined>(picture);
  useEffect(() => {
    shows.current = picture;
    return () => {
      shows.current = undefined;
    };
  }, [picture]);

  const failed = (e: unknown, what: "load" | "refused") => {
    const why = e instanceof TrainingError ? e.problem : null;
    if (why === "code") return onLocked();
    if (what === "load" || why !== "offline") return setProblem(what);
    setProblem("unknown");
    look();
  };
  /** After a delete without an answer: it may be gone, and then the list says so. */
  const look = () => {
    setStale(false);
    askTraining<EveningPictures>({ code }, "GET", `/evenings/${evening}`).then(setData, () => setStale(true));
  };
  useEffect(() => {
    let live = true;
    askTraining<EveningPictures>({ code }, "GET", `/evenings/${evening}`).then(
      (d) => live && setData(d),
      (e: unknown) => live && failed(e, "load"),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, evening, attempt]);

  // Back in the grid, on the one that was open.
  useEffect(() => {
    if (picture) last.current = picture;
    else if (last.current) {
      const from = grid.current?.querySelector<HTMLElement>(`[data-picture="${last.current}"]`);
      (from ?? title.current)?.focus();
      last.current = null;
    }
  }, [picture]);

  // It lies over the page, so it goes again.
  useEffect(() => {
    if (!said) return;
    const gone = setTimeout(() => setSaid(""), 5000);
    return () => clearTimeout(gone);
  }, [said]);

  const phones = data?.phones ?? [];
  const all = data?.pictures ?? [];
  // Those that can show people come first. In the order they were made otherwise.
  const chosen = all.filter((p) => filter === "all" || (filter === "whole" ? p.whole : p.phone === filter));
  const isSession = data?.session !== undefined;
  const whole = chosen.filter((p) => p.whole);
  const board = chosen.filter((p) => !p.whole);
  const shown = [...whole, ...board];
  const at = shown.findIndex((p) => p.id === picture);
  const open = shown[at];
  const text = (p: PictureInfo) =>
    pictureText(p, { phones, from: data!.from, games: new Set(all.map((x) => x.game)).size, visitors: data!.visitors });

  const show = (p: PictureInfo, instead: boolean) => {
    const index = shown.indexOf(p);
    setCount((n) => Math.max(n, upTo(index)));
    // It lies over the text of the picture, and is about the grid.
    if (problem === "came" || problem === "mark") setProblem(null);
    onOpen(p.id, instead);
  };
  /** Of what is on this page: when more came in since, the server says no, and that has to be looked at first. */
  const mark = async (use: Use) => {
    const ask = askFor(use, { phones, visitors: data!.visitors! });
    if (ask && !confirm(ask)) return;
    setBusy(true);
    setProblem(null);
    setSaid("");
    try {
      await askTraining({ code }, "PATCH", `/evenings/${evening}`, { use, version: data!.version });
      setData(await askTraining<EveningPictures>({ code }, "GET", `/evenings/${evening}`));
      setSaid("Saved.");
      onChanged();
    } catch (e) {
      const why = e instanceof TrainingError ? e.problem : null;
      if (why === "code") return onLocked();
      setProblem(why === "changed" ? "came" : "mark");
      look();
    } finally {
      setBusy(false);
    }
  };
  /** All of one phone's in this evening. More may have come in since the list was fetched, so it is fetched again. */
  const removePhone = async (phone: number) => {
    setBusy(true);
    setProblem(null);
    setSaid("");
    let now: EveningPictures;
    try {
      now = await askTraining<EveningPictures>({ code }, "GET", `/evenings/${evening}`);
      setData(now);
    } catch (e) {
      const locked = e instanceof TrainingError && e.problem === "code";
      return locked ? onLocked() : setProblem("refused");
    } finally {
      setBusy(false);
    }
    const count = now.pictures.filter((p) => p.phone === phone).length;
    if (count === 0) return setSaid(outcome.already);
    if (!confirm(question.phoneOfEvening(count, letter(now.phones.indexOf(phone)), now.logs.includes(phone)))) return;
    await remove(`/evenings/${evening}?phone=${phone}`, (p) => p.phone === phone, now);
  };
  const remove = async (path: string, gone: (p: PictureInfo) => boolean, of = data!) => {
    const from = picture;
    setBusy(true);
    setProblem(null);
    setSaid("");
    try {
      await askTraining({ code }, "DELETE", path);
      const left = of.pictures.filter((p) => !gone(p));
      setData({ ...of, pictures: left });
      setSaid("Deleted.");
      onChanged();
      // Someone went back with the browser meanwhile.
      if (shows.current !== from) return;
      if (left.length === 0) return onBack(open ? 2 : 1);
      if (open) {
        const next = shown[at + 1] ?? shown[at - 1];
        if (!next) return onBack();
        show(next, true);
        caption.current?.focus({ preventScroll: true });
      } else {
        setFilter("all");
        title.current?.focus();
      }
    } catch (e) {
      failed(e, "refused");
    } finally {
      setBusy(false);
    }
  };

  const go = (step: 1 | -1) => {
    const to = shown[at + step];
    if (open && to && !busy) show(to, true);
  };
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // Escape while the question is open only closes the question.
      if (e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return;
      if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "Escape" && !busy) onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const thumbs = (some: PictureInfo[], large: boolean) => (
    <div className={large ? "training-grid training-grid--whole" : "training-grid"}>
      {some.map((p) => (
        <button key={p.id} type="button" data-picture={p.id} className="training-thumb" onClick={() => show(p, false)}>
          <Thumb code={code} id={p.id} alt={text(p).alt} onLocked={onLocked} />
        </button>
      ))}
    </div>
  );
  /** Every picture of the evening is on the page. Before that nobody can have looked at all of them. */
  const showsAll = filter === "all" && shown.length <= count;
  const phoneLetter = typeof filter === "number" ? letter(phones.indexOf(filter)) : null;
  return (
    <>
      <div>
        <button type="button" className="link-back link-back--button" disabled={busy} onClick={() => onBack()}>
          <ChevronLeft aria-hidden="true" /> {open ? "Back to pictures" : "All evenings"}
        </button>
        <h1 className="phone-title" tabIndex={-1} ref={title}>
          {data ? eveningTitle(data, now) : "Pictures"}
        </h1>
      </div>
      {problem === "load" && (
        <Banner
          tone="bad"
          action={{
            label: "Try again",
            onClick: () => {
              setProblem(null);
              setAttempt((n) => n + 1);
            },
          }}
        >
          The pictures couldn't be loaded.
        </Banner>
      )}
      {data && !open && (
        <>
          <div className="training-block__actions training-show">
            <label className="label" htmlFor="training-show">
              Show
            </label>
            <select
              id="training-show"
              className="input"
              value={String(filter)}
              onChange={({ target: { value } }) => {
                setFilter(value === "all" || value === "whole" ? value : Number(value));
                setCount(AT_FIRST);
              }}
            >
              <option value="all">All pictures ({all.length})</option>
              <option value="whole">
                {isSession ? "Board not found" : "Whole view"} ({all.filter((p) => p.whole).length})
              </option>
              {phones.map((p, i) => (
                <option key={p} value={p}>
                  Phone {letter(i)} ({all.filter((x) => x.phone === p).length})
                </option>
              ))}
            </select>
            {phoneLetter && shown.length > 0 && (
              <Button variant="danger" disabled={busy} onClick={() => void removePhone(filter as number)}>
                Delete phone {phoneLetter}'s pictures
              </Button>
            )}
          </div>
          {shown.length === 0 && <p className="muted">No pictures here.</p>}
          <div className="stack" ref={grid}>
            {whole.length > 0 && (
              <>
                <h2>
                  {isSession ? "Board not found by the camera" : "Whole view"} ({whole.length}): check these for people
                </h2>
                <p className="muted">
                  People can be hard to see when they are far away or in the dark. Not sure? Delete the picture.
                </p>
                {thumbs(whole.slice(0, count), true)}
              </>
            )}
            {board.length > 0 && count > whole.length && (
              <>
                {whole.length > 0 && <h2>Around the board ({board.length})</h2>}
                {thumbs(board.slice(0, count - whole.length), false)}
              </>
            )}
          </div>
          {shown.length > count && (
            <Button onClick={() => setCount(count + MORE)}>Show {Math.min(MORE, shown.length - count)} more</Button>
          )}
          {data.visitors && all.length > 0 && (
            <div className="training-text">
              <fieldset className="training-uses">
                <legend>What may this {isSession ? "session" : "evening"} be used for?</legend>
                {CHOICES.map(({ use, title, text }) => {
                  const chosen = data.visitors!.use === use;
                  const why =
                    whyNotFor(use, { phones, visitors: data.visitors! }, now) ??
                    (use === "not-yet" || chosen || showsAll
                      ? null
                      : `You can choose this when ${filter === "all" ? "all pictures are shown" : `"All pictures" is chosen and they are all shown`}.`);
                  return (
                    <div key={use}>
                      <label className="training-check training-check--long">
                        <input
                          type="radio"
                          name="training-use"
                          checked={chosen}
                          disabled={busy || why !== null}
                          aria-describedby={why === null ? undefined : `training-not-${use}`}
                          onChange={() => void mark(use)}
                        />
                        <span>
                          <b>{title}</b> {isSession ? FOR_SESSION[use] : text}
                        </span>
                      </label>
                      {why !== null && (
                        <p className="muted" id={`training-not-${use}`}>
                          {why}
                        </p>
                      )}
                    </div>
                  );
                })}
              </fieldset>
              {isSession && (
                <p className="muted">
                  The darts still have to be marked before anything is trained or tested with these pictures.
                </p>
              )}
            </div>
          )}
        </>
      )}
      {open && (
        <Large
          code={code}
          id={open.id}
          alt={text(open).alt}
          busy={busy}
          onLocked={onLocked}
          onAsk={() => {
            setSaid("");
            setProblem(null);
          }}
          onDelete={() => void remove(`/pictures/${open.id}`, (p) => p.id === open.id)}
        >
          <p ref={caption} tabIndex={-1}>
            {text(open).line}
            <br />
            <span className="muted">
              {text(open).why} · {at + 1} of {shown.length}
            </span>
            {data?.visitors && !isSession && (
              <>
                <br />
                {scoreText(data.visits.find((v) => v.game === open.game && v.turn === open.turn)?.darts)}
              </>
            )}
          </p>
          <div className="training-block__actions">
            <Button onClick={() => go(-1)} disabled={busy || at === 0}>
              Previous
            </Button>
            <Button onClick={() => go(1)} disabled={busy || at === shown.length - 1}>
              Next
            </Button>
          </div>
        </Large>
      )}
      <div className="training-said">
        <p role="status" data-testid="training-said">
          {said}
        </p>
        {(problem === "refused" || problem === "unknown") && (
          <Banner tone="bad" {...(problem === "unknown" && stale && { action: { label: "Refresh", onClick: look } })}>
            {outcome[problem]("deleted")}
          </Banner>
        )}
        {problem === "came" && (
          <Banner tone="bad">
            Something came in after you opened this evening, and it's here now. Look at that too.
          </Banner>
        )}
        {problem === "mark" && <Banner tone="bad">That may not have been saved. Check it, and try again.</Banner>}
      </div>
    </>
  );
}

interface OnePicture {
  code: string;
  id: string;
  alt: string;
  onLocked: () => void;
}

const Loading = ({ alt }: { alt: string }) => <span className="k-skeleton" role="img" aria-label={`${alt}, loading`} />;

function Thumb({ code, id, alt, onLocked }: OnePicture) {
  const { picture } = useTrainingPicture(code, id, onLocked);
  if (picture.kind === "done") return <img src={picture.url} alt={alt} decoding="async" />;
  if (picture.kind === "loading") return <Loading alt={alt} />;
  // It is inside a button: opening it tries again.
  return <span className="training-failed">This picture couldn't be loaded.</span>;
}

/**
 * One picture, and the question before deleting it. Asked on the page: a window of the browser can cover the picture,
 * and after a few of them Chrome offers to block them, after which the button would do nothing.
 */
function Large({
  code,
  id,
  alt,
  busy,
  onLocked,
  onAsk,
  onDelete,
  children,
}: OnePicture & { busy: boolean; onAsk: () => void; onDelete: () => void; children: ReactNode }) {
  const { picture, retry } = useTrainingPicture(code, id, onLocked);
  /** The address of the picture that is on the screen. */
  const [drawn, setDrawn] = useState<string | null>(null);
  /** The picture the question is about: another one closes it. */
  const [asked, setAsked] = useState<string | null>(null);
  const first = useRef<HTMLDivElement>(null);
  const asking = asked === id;
  if (asked !== null && !asking) setAsked(null);
  // Nobody deletes a picture they haven't seen, unless it can't be shown.
  const seen = picture.kind === "failed" || (picture.kind === "done" && drawn === picture.url);
  // Without scrolling: the button must stay under the finger that just tapped.
  const focus = () => first.current?.querySelector("button")?.focus({ preventScroll: true });
  useEffect(() => {
    if (asking) focus();
  }, [asking]);
  const keep = () => {
    flushSync(() => setAsked(null));
    focus();
  };
  // Wherever the focus is, and before the page takes it as a step back.
  useEffect(() => {
    if (!asking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (!busy) keep();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });
  return (
    <section className="training-large" aria-label="Picture">
      <div className="training-large__picture">
        {picture.kind === "done" && (
          <img
            key={picture.url}
            src={picture.url}
            alt={alt}
            decoding="sync"
            onLoad={() => setDrawn(picture.url)}
            onError={() => setDrawn(picture.url)}
          />
        )}
        {picture.kind === "loading" && <Loading alt={alt} />}
        {picture.kind === "failed" && (
          <span className="training-failed">
            This picture couldn't be loaded.
            <Button onClick={retry}>Try again</Button>
          </span>
        )}
      </div>
      {children}
      <div
        className={asking ? "training-ask training-ask--open" : "training-ask"}
        role="group"
        aria-label="Delete"
        aria-describedby={asking ? "training-ask" : undefined}
        ref={first}
      >
        <p id="training-ask">Delete this picture? This can't be undone.</p>
        {asking ? (
          <>
            <Button key="keep" disabled={busy} onClick={keep}>
              Keep
            </Button>
            <Button key="delete" variant="danger" disabled={busy} onClick={onDelete}>
              Delete
            </Button>
          </>
        ) : (
          <Button
            key="ask"
            variant="danger"
            disabled={busy || !seen}
            onClick={() => {
              onAsk();
              setAsked(id);
            }}
          >
            Delete this picture
          </Button>
        )}
      </div>
    </section>
  );
}
