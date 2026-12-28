import { Button } from "@knurl/ui";
import { Lock } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ClosedSet, LabInfo, Progress, SetInfo } from "../src/server";
import { type Filter, groupsOf, pairsOf } from "../src/view";
import { hrefOf, useProgress, useResults, useRoute } from "./hooks";
import { type Job, type Model, useJob } from "./job";
import { Results } from "./Results";
import { Sign } from "./signs";
import { SHOWS, Turn } from "./Turn";

const isOpen = (s: SetInfo | ClosedSet): s is SetInfo => !("refused" in s);
const thousands = (n: number) => n.toLocaleString("en-GB");
const NO_FILTER: Filter = { part: null, cause: null };

export function App({ lab }: { lab: LabInfo }) {
  const [first, setFirst] = useState(lab.models[0]?.sha256 ?? "");
  const [second, setSecond] = useState(lab.models[1]?.sha256 ?? "");
  const models = [first, ...(second && second !== first ? [second] : [])].flatMap(
    (m) => lab.models.find((l) => l.sha256 === m) ?? [],
  );
  const names = models.map((m) => m.name);
  const open = useMemo(() => lab.sets.filter(isOpen), [lab]);
  const groups = [
    { title: "Boards they weren't trained on", sets: lab.sets.filter((s) => !isOpen(s) || !s.boardIsKnown) },
    { title: "Boards the models know", sets: open.filter((s) => s.boardIsKnown) },
  ].filter((g) => g.sets.length > 0);
  const route = useRoute();
  const set = lab.sets.find((s) => s.name === route.set) ?? groups.flatMap((g) => g.sets).find(isOpen) ?? lab.sets[0];

  const [looked, setLooked] = useState(0);
  const { job, says, start, stop } = useJob(() => setLooked((n) => n + 1));
  const hashes = models.map((m) => m.sha256);
  const progress = useProgress(open, hashes, looked);
  const isDone = set !== undefined && hashes.length > 0 && hashes.every((m) => progress(set.name, m)?.totals);
  const loaded = useResults(isDone ? set.name : null, hashes);

  // Of this set and these models. Another choice begins without.
  const about = `${set?.name} ${hashes.join()}`;
  const [filtered, setFiltered] = useState({ about, filter: NO_FILTER });
  const filter = filtered.about === about ? filtered.filter : NO_FILTER;
  const [shows, setShows] = useState(SHOWS);

  const pairs = useMemo(() => (loaded ? pairsOf(loaded.results) : []), [loaded]);
  const listed = loaded ? groupsOf(loaded.results, names, filter).flatMap((g) => g.pairs) : [];
  const pair = pairs.find((p) => p.id === route.turn);

  // Back from a turn, the list is where it was, with that turn marked.
  const scrolled = useRef(0);
  const last = useRef<string | null>(null);
  const turn = pair?.id ?? null;
  useLayoutEffect(() => {
    if (turn !== null) last.current = turn;
    // Not returned: in some browsers it gives a promise, and React would take that for a cleanup.
    else scrollTo(0, scrolled.current);
  }, [turn]);

  if (pair && set && isOpen(set))
    return (
      <Turn
        set={set}
        names={names}
        pair={pair}
        order={listed.some((p) => p.id === pair.id) ? listed : pairs}
        shows={shows}
        onShows={setShows}
      />
    );

  const option = (m: Model) => (
    <option key={m.sha256} value={m.sha256}>
      {m.name}
    </option>
  );
  return (
    <div
      className="lab"
      onClickCapture={() => (scrolled.current = scrollY)}
      onKeyDownCapture={() => (scrolled.current = scrollY)}
    >
      <header className="top">
        <strong className="top__name">Knurl</strong> Failure Explorer
        <label>
          First <Sign who={0} />
          <select value={first} onChange={(e) => setFirst(e.target.value)}>
            {lab.models.map(option)}
          </select>
        </label>
        <label>
          Second <Sign who={1} />
          <select value={second === first ? "" : second} onChange={(e) => setSecond(e.target.value)}>
            {lab.models.filter((m) => m.sha256 !== first).map(option)}
            <option value="">No second model</option>
          </select>
        </label>
        <span className="muted top__where">Only on this PC</span>
      </header>
      <nav aria-label="Photos">
        {groups.map(({ title, sets }) => (
          <section key={title}>
            <h2>{title}</h2>
            {sets.map((s) => (
              <a key={s.name} href={hrefOf(s.name)} aria-current={s === set ? "page" : undefined}>
                <strong>{s.name}</strong>
                {isOpen(s) ? (
                  <About set={s} models={models} progress={(m) => progress(s.name, m)} />
                ) : (
                  <span className="muted">
                    {s.isLocked ? (
                      <>
                        <Lock aria-hidden="true" /> Locked
                      </>
                    ) : (
                      "Not opened"
                    )}
                  </span>
                )}
              </a>
            ))}
          </section>
        ))}
      </nav>
      <main>
        {job && <Looking job={job} stop={stop} />}
        {says && says.set === set?.name && <p role="status">{says.text}</p>}
        {!set ? (
          <p className="alone">There are no photos here yet. The app looks in {lab.folder}</p>
        ) : !isOpen(set) ? (
          <>
            <h1>{set.isLocked ? "This set is locked." : "This set couldn't be opened."}</h1>
            <p>{set.isLocked ? "Looking at what goes wrong in it would spoil it as a test." : set.refused}</p>
          </>
        ) : models.length === 0 ? (
          <p className="alone">There is no model here yet. The app looks in {lab.folder}</p>
        ) : loaded ? (
          <>
            <Results
              set={set}
              names={names}
              loaded={loaded}
              filter={filter}
              onFilter={(filter) => setFiltered({ about, filter })}
              last={last.current}
            />
            <Made loaded={loaded} models={models} again={(m) => start(m, set.name, true)} isBusy={job !== null} />
          </>
        ) : isDone || hashes.some((m) => !progress(set.name, m)) ? (
          <p role="status">Working out the figures. With thousands of photos that can take a few seconds.</p>
        ) : (
          models.map((m) => {
            const p = progress(set.name, m.sha256);
            const isLooking = job?.set === set.name && job.model.sha256 === m.sha256;
            return p && !p.totals && !isLooking ? (
              <Ask key={m.sha256} name={m.name} progress={p} isBusy={job !== null} start={() => start(m, set.name)} />
            ) : null;
          })
        )}
      </main>
    </div>
  );
}

/** Under the name of a set. */
function About({
  set,
  models,
  progress,
}: {
  set: SetInfo;
  models: Model[];
  progress: (model: string) => Progress | null;
}) {
  const totals = models.map((m) => progress(m.sha256)?.totals);
  return (
    <>
      <span>
        {thousands(set.turns)} turns{set.boardIsKnown && <strong>. Too high</strong>}
      </span>
      {totals.some(Boolean) && (
        <span className="muted">
          {totals.map(
            (t, i) =>
              t && (
                <span key={i} className="about__right">
                  <Sign who={i as 0 | 1} />
                  <span className="k-sr">{models[i]!.name}: </span> {thousands(t.turns.right)}
                </span>
              ),
          )}{" "}
          right
        </span>
      )}
    </>
  );
}

function Ask({
  name,
  progress: { photos, seen },
  isBusy,
  start,
}: {
  name: string;
  progress: Progress;
  isBusy: boolean;
  start: () => void;
}) {
  return (
    <section className="ask">
      <h1>
        {seen === 0 ? `${name} hasn't looked at these photos yet.` : `${name} hasn't seen all of these photos yet.`}
      </h1>
      <p>
        {seen === 0
          ? "It looks at each photo once, on this PC. After that the result is kept."
          : `It has seen ${thousands(seen)} of ${thousands(photos)} photos.`}
      </p>
      {!("gpu" in navigator) && <p>This browser can't use the graphics card, so it takes much longer.</p>}
      <Button variant="primary" disabled={isBusy} onClick={start}>
        {seen === 0 ? "Let it look" : "Go on"}
      </Button>
    </section>
  );
}

function Looking({ job: { model, seen, all, minutesLeft, again }, stop }: { job: Job; stop: () => void }) {
  const left = minutesLeft === null ? "" : ` About ${minutesLeft} ${minutesLeft === 1 ? "minute" : "minutes"} left.`;
  return (
    <section className="looking">
      <p>
        {all === 0
          ? `Getting ${model.name} ready.`
          : `${model.name} is looking${again ? " again" : ""}: ${thousands(seen)} of ${thousands(all)} photos.${left}`}
      </p>
      <progress max={Math.max(1, all)} value={seen} aria-label={`Photos that ${model.name} has seen`} />
      <Button onClick={stop}>Stop</Button>
    </section>
  );
}

/** How the figures were made, for who wants to check them. */
function Made({
  loaded: { results },
  models,
  again,
  isBusy,
}: {
  loaded: { results: { turns: { seen: { backend: string } }[]; versions: { detector: string; rules: string } }[] };
  models: Model[];
  again: (model: Model) => void;
  isBusy: boolean;
}) {
  const { detector, rules } = results[0]!.versions;
  const ran = results.map((r, i) => {
    const on = new Set(r.turns.map((t) => (t.seen.backend === "webgpu" ? "the graphics card" : "the processor")));
    return `${models[i]!.name} ran on ${[...on].join(" and ") || "nothing"}`;
  });
  return (
    <details className="made">
      <summary>How these figures were made</summary>
      <p>
        {ran.join(", ")}. Version of the detector: {detector}. Version of the counting rules: {rules}.
      </p>
      <p>A model should see exactly the same each time. You can check that. The first look always stays.</p>
      {models.map((m) => (
        <Button key={m.sha256} disabled={isBusy} onClick={() => again(m)}>
          Let {m.name} look again
        </Button>
      ))}
    </details>
  );
}
