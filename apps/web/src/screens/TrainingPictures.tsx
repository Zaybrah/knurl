import { Banner, Button } from "@knurl/ui";
import { ChevronLeft } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { askTraining, TrainingError, type EveningPictures, type PictureInfo } from "../training/api";
import { useTrainingPicture } from "../training/useTrainingPicture";
import { eveningTitle, letter, pictureText, question } from "../training/words";

const AT_ONCE = 24;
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
  onDeleted,
  onLocked,
}: {
  code: string;
  evening: string;
  picture: string | null;
  /** `instead`: in place of the one that is open now, so that Back leads to the grid. */
  onOpen: (picture: string, instead: boolean) => void;
  /** One step: from a picture to the grid, and from the grid to the evenings. Two to leave a picture and the grid. */
  onBack: (steps?: 1 | 2) => void;
  onDeleted: () => void;
  onLocked: () => void;
}) {
  const [data, setData] = useState<EveningPictures | null>(null);
  const [problem, setProblem] = useState<"load" | "delete" | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [count, setCount] = useState(AT_ONCE);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [now] = useState(() => Date.now());
  const grid = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const last = useRef<string | null>(null);

  const failed = (e: unknown, what: "load" | "delete") => {
    if (e instanceof TrainingError && e.problem === "code") return onLocked();
    setProblem(what);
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
  const shown = all.filter((p) => filter === "all" || (filter === "whole" ? p.why === "no-board" : p.phone === filter));
  const at = shown.findIndex((p) => p.id === picture);
  const open = shown[at];
  const text = (p: PictureInfo) =>
    pictureText(p, { phones, from: data!.from, games: new Set(all.map((x) => x.game)).size });

  const remove = async (ask: string, path: string, gone: (p: PictureInfo) => boolean) => {
    if (!confirm(ask)) return;
    setBusy(true);
    setProblem(null);
    setSaid("");
    try {
      await askTraining({ code }, "DELETE", path);
      const left = all.filter((p) => !gone(p));
      setData({ ...data!, pictures: left });
      setSaid("Deleted.");
      onDeleted();
      if (left.length === 0) return onBack(open ? 2 : 1);
      if (open) {
        const next = shown[at + 1] ?? shown[at - 1];
        if (next) onOpen(next.id, true);
        else onBack();
      } else {
        setFilter("all");
        title.current?.focus();
      }
    } catch (e) {
      failed(e, "delete");
    } finally {
      setBusy(false);
    }
  };

  const go = (step: 1 | -1) => {
    const to = shown[at + step];
    if (open && to) onOpen(to.id, true);
  };
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "Escape") onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const phoneLetter = typeof filter === "number" ? letter(phones.indexOf(filter)) : null;
  return (
    <>
      <div>
        <button type="button" className="link-back link-back--button" onClick={() => onBack()}>
          <ChevronLeft aria-hidden="true" /> {open ? "All pictures" : "All evenings"}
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
                setCount(AT_ONCE);
              }}
            >
              <option value="all">All pictures</option>
              {phones.map((p, i) => (
                <option key={p} value={p}>
                  Phone {letter(i)}
                </option>
              ))}
              <option value="whole">Whole view (check these for people)</option>
            </select>
            {phoneLetter && shown.length > 0 && (
              <Button
                variant="danger"
                disabled={busy}
                onClick={() =>
                  void remove(
                    question.phoneOfEvening(shown.length, phoneLetter),
                    `/evenings/${evening}?phone=${String(filter)}`,
                    (p) => p.phone === filter,
                  )
                }
              >
                Delete phone {phoneLetter}'s pictures
              </Button>
            )}
          </div>
          {shown.length === 0 && <p className="muted">No pictures here.</p>}
          <div className="training-grid" ref={grid}>
            {shown.slice(0, count).map((p) => (
              <button
                key={p.id}
                type="button"
                data-picture={p.id}
                className="training-thumb"
                onClick={() => onOpen(p.id, false)}
              >
                <Picture code={code} id={p.id} alt={text(p).alt} onLocked={onLocked} />
              </button>
            ))}
          </div>
          {shown.length > count && (
            <Button onClick={() => setCount(count + AT_ONCE)}>
              Show {Math.min(AT_ONCE, shown.length - count)} more
            </Button>
          )}
        </>
      )}
      {open && (
        <section className="training-large" aria-label="Picture">
          <div className="training-large__picture">
            <Picture key={open.id} code={code} id={open.id} alt={text(open).alt} onLocked={onLocked} large />
          </div>
          <p>
            {text(open).line}
            <br />
            <span className="muted">
              {text(open).why} · {at + 1} of {shown.length}
            </span>
          </p>
          <div className="training-block__actions">
            <Button onClick={() => go(-1)} disabled={at === 0}>
              Previous
            </Button>
            <Button onClick={() => go(1)} disabled={at === shown.length - 1}>
              Next
            </Button>
          </div>
          <div>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() =>
                void remove(
                  "Delete this picture? This can't be undone.",
                  `/pictures/${open.id}`,
                  (p) => p.id === open.id,
                )
              }
            >
              Delete this picture
            </Button>
          </div>
        </section>
      )}
      <div className="training-said">
        <p role="status" data-testid="training-said">
          {said}
        </p>
        {problem === "delete" && <Banner tone="bad">That didn't work. Nothing was deleted. Try again.</Banner>}
      </div>
    </>
  );
}

function Picture({
  code,
  id,
  alt,
  large = false,
  onLocked,
}: {
  code: string;
  id: string;
  alt: string;
  large?: boolean;
  onLocked: () => void;
}) {
  const { picture, retry } = useTrainingPicture(code, id, onLocked);
  if (picture.kind === "done") return <img src={picture.url} alt={alt} decoding="async" />;
  if (picture.kind === "loading") return <span className="k-skeleton" role="img" aria-label={`${alt}, loading`} />;
  return (
    <span className="training-failed">
      This picture couldn't be loaded.
      {/* In the grid it is inside a button: opening it tries again. */}
      {large && <Button onClick={retry}>Try again</Button>}
    </span>
  );
}
