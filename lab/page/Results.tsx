import { Banner, Button } from "@knurl/ui";
import { ChevronDown, ChevronRight, CircleX, X } from "lucide-react";
import { Fragment, useState } from "react";
import { boardCrop } from "../src/places";
import type { Result, Share } from "../src/result";
import type { SetInfo } from "../src/server";
import {
  briefly,
  type Cell,
  CAUSE_NAMES,
  type CauseFilter,
  causesOf,
  countOf,
  type Filter,
  groupsOf,
  mostOften,
  pairsOf,
  type Part,
  partName,
  PARTS,
  segmentName,
  turnName,
  type TurnPair,
} from "../src/view";
import { alone, asKnown } from "../src/words";
import { photoUrl } from "./api";
import { hrefOf, type Loaded } from "./hooks";
import { Pattern, Sign } from "./signs";

/** With fewer turns than this the range is wide. */
const FEW = 100;
const percent = (n: number) => Math.round(100 * n);
const thousands = (n: number) => n.toLocaleString("en-GB");
const plural = (n: number, one: string, more = `${one}s`) => `${thousands(n)} ${n === 1 ? one : more}`;

export function Results({
  set,
  names,
  loaded,
  filter,
  onFilter,
  last,
}: {
  set: SetInfo;
  names: string[];
  loaded: Loaded;
  filter: Filter;
  onFilter: (filter: Filter) => void;
  /** The turn that was open. */
  last: string | null;
}) {
  const { results, comparison } = loaded;
  const [first] = results as [Result];
  const without = first.withoutPicture.length;
  return (
    <>
      <h1>{comparison?.title ?? alone(names[0]!, first.totals, set.boardIsKnown)}</h1>
      {comparison && <p className="reason">{comparison.reason}</p>}
      {set.boardIsKnown && (
        <Banner>
          <strong>These figures come out too high.</strong> The models were trained on these boards. They show whether a
          new model got worse, not how well it does on another board.
        </Banner>
      )}
      {set.note && <p className="muted">{set.note}</p>}
      {without > 0 && (
        <p className="muted">
          {plural(without, "turn")} {without === 1 ? "has" : "have"} no usable picture. They count as neither right nor
          wrong.
        </p>
      )}
      <Moved set={set} names={names} results={results} />
      <Figures results={results} names={names} known={set.boardIsKnown} />
      {comparison && (
        <Difference
          results={results}
          names={names}
          chosen={filter.part}
          onChoose={(part) => onFilter({ ...filter, part: part === filter.part ? null : part })}
        />
      )}
      <Causes
        results={results}
        names={names}
        chosen={filter.cause}
        onChoose={(cause) => onFilter({ ...filter, cause: cause === filter.cause ? null : cause })}
      />
      <TurnList set={set} results={results} names={names} filter={filter} onFilter={onFilter} last={last} />
    </>
  );
}

/** Only when a figure isn't what it was: the code changed what the models see or what counts. */
function Moved({ set, names, results }: { set: SetInfo; names: string[]; results: Result[] }) {
  const moved = names.flatMap((name, i) => {
    const says = asKnown(results[i]!.totals, set.known?.[name]);
    return says.startsWith("No.") ? [`${name} gives other figures than before.${says.slice(3)}`] : [];
  });
  return moved.map((text) => (
    <Banner key={text} tone="bad">
      {text}
    </Banner>
  ));
}

function Figures({ results, names, known }: { results: Result[]; names: string[]; known: boolean }) {
  const extra = results.map((r, i) => `${thousands(r.totals.extra)} with ${names[i]}`).join(", ");
  const { of } = results[0]!.totals.turns;
  return (
    <section className={`figures${known ? " is-known" : ""}`} aria-label="Turns and darts right">
      <div className="scale" aria-hidden="true">
        {["0%", "25", "50", "75", "100%"].map((n) => (
          <span key={n}>{n}</span>
        ))}
      </div>
      {(["turns", "darts"] as const).map((what) => (
        <Fragment key={what}>
          {results.map(({ totals }, i) => (
            <Figure
              key={i}
              what={what}
              isFirst={i === 0}
              who={i as 0 | 1}
              name={names[i]!}
              share={totals[what]}
              strictly={what === "turns" ? totals.exactTurns : totals.exactDarts}
              known={known}
            />
          ))}
        </Fragment>
      ))}
      <p>Darts that aren't there: {extra}</p>
      <p className="muted">
        {of < FEW
          ? "With so few turns, the real figure can be anywhere in this range."
          : "The real figure is very likely in this range."}
      </p>
    </section>
  );
}

function Figure({
  what,
  isFirst,
  who,
  name,
  share: { right, of, margin },
  strictly,
  known,
}: {
  what: "turns" | "darts";
  isFirst: boolean;
  who: 0 | 1;
  name: string;
  share: Share;
  strictly: number;
  known: boolean;
}) {
  const [from, to, at] = [margin.from, margin.to, of === 0 ? 0 : right / of].map(percent) as [number, number, number];
  const range = of === 0 ? "No darts" : `${at}%, between ${from} and ${to}%${known ? " on boards it knows" : ""}`;
  return (
    <div className={`figure is-${what}`}>
      <span className="figure__what">{isFirst && (what === "turns" ? "Turns right" : "Darts right")}</span>
      <span className="figure__count">
        <Sign who={who} /> {thousands(right)} of {thousands(of)}
      </span>
      <span
        className="figure__scale"
        role="img"
        aria-label={`${name}: ${thousands(right)} of ${thousands(of)} ${what} right, ${range}`}
      >
        <span className={`figure__range is-${who}`} style={{ left: `${from}%`, width: `${to - from}%` }} />
        <span className="figure__at" style={{ left: `${at}%` }}>
          <Sign who={who} />
        </span>
      </span>
      <span className="figure__says" aria-hidden="true">
        {range}
        {strictly !== right && (
          <span className="muted">
            {" "}
            Strictly {thousands(strictly)} of {thousands(of)}
          </span>
        )}
      </span>
    </div>
  );
}

function Difference({
  results,
  names,
  chosen,
  onChoose,
}: {
  results: Result[];
  names: string[];
  chosen: Part | null;
  onChoose: (part: Part) => void;
}) {
  const pairs = pairsOf(results);
  const parts = PARTS.map((part) => ({ part, count: pairs.filter((p) => p.part === part).length }));
  return (
    <section className="difference" aria-label="Where they differ">
      <div className="difference__names">
        {parts.map(({ part, count }) => (
          <button
            key={part}
            type="button"
            className="choice"
            aria-pressed={part === chosen}
            disabled={count === 0}
            onClick={() => onChoose(part)}
          >
            <span className={`swatch is-${part}`} aria-hidden="true">
              <Fill part={part} />
            </span>
            {partName(part, names)} <strong>{thousands(count)}</strong>
          </button>
        ))}
      </div>
      <div className="difference__bar" aria-hidden="true">
        {parts
          .filter(({ count }) => count > 0)
          .map(({ part, count }) => (
            <span
              key={part}
              className={`is-${part}${part === chosen ? " is-chosen" : ""}`}
              style={{ flexGrow: count }}
              onClick={() => onChoose(part)}
            >
              <Fill part={part} />
            </span>
          ))}
      </div>
    </section>
  );
}

const Fill = ({ part }: { part: Part }) =>
  part === "first" ? <Pattern who={0} /> : part === "second" ? <Pattern who={1} /> : null;

function Causes({
  results,
  names,
  chosen,
  onChoose,
}: {
  results: Result[];
  names: string[];
  chosen: CauseFilter | null;
  onChoose: (cause: CauseFilter) => void;
}) {
  const [open, setOpen] = useState(false);
  const causes = causesOf(results);
  const most = Math.max(1, ...results.flatMap((r) => [...causes, "extra" as const].map((c) => countOf(r, c))));
  const row = (cause: CauseFilter, isSmall = false) => (
    <tr key={cause} className={`${isSmall ? "is-small" : ""}${cause === chosen ? " is-chosen" : ""}`}>
      <th scope="row">
        <button type="button" className="choice" aria-pressed={cause === chosen} onClick={() => onChoose(cause)}>
          {CAUSE_NAMES[cause]}
        </button>
        {cause === "missed" && (
          <button
            type="button"
            className="more"
            aria-expanded={open}
            aria-label="Two kinds of missed"
            onClick={() => setOpen(!open)}
          >
            {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
          </button>
        )}
      </th>
      {results.map((r, i) => {
        const count = countOf(r, cause);
        return (
          <td key={i}>
            <span
              className={`bar is-${i}`}
              style={{ "--part": count / most } as React.CSSProperties}
              aria-hidden="true"
            />
            {thousands(count)}
          </td>
        );
      })}
    </tr>
  );
  return (
    <section className="causes">
      <h2>What goes wrong most</h2>
      <p>{mostOften(names[0]!, results[0]!.totals)}</p>
      <table>
        <thead>
          <Heads names={names} first={<th scope="col">Cause</th>} />
        </thead>
        <tbody>
          {causes.flatMap((c) => [
            row(c),
            ...(c === "missed" && open ? [row("missed-unseen", true), row("missed-uncounted", true)] : []),
          ])}
          <tr className="is-sum">
            <th scope="row">Darts right</th>
            {results.map(({ totals: { darts } }, i) => (
              <td key={i}>
                {thousands(darts.right)} of {thousands(darts.of)}
              </td>
            ))}
          </tr>
          {row("extra")}
        </tbody>
      </table>
    </section>
  );
}

export const Heads = ({ names, first }: { names: string[]; first: React.ReactNode }) => (
  <tr>
    {first}
    {names.map((name, i) => (
      <th key={i} scope="col">
        <Sign who={i as 0 | 1} /> {name}
      </th>
    ))}
  </tr>
);

function TurnList({
  set,
  results,
  names,
  filter,
  onFilter,
  last,
}: {
  set: SetInfo;
  results: Result[];
  names: string[];
  filter: Filter;
  onFilter: (filter: Filter) => void;
  last: string | null;
}) {
  const groups = groupsOf(results, names, filter);
  const shown = groups.reduce((n, g) => n + g.pairs.length, 0);
  const isFiltered = filter.part !== null || filter.cause !== null;
  if (shown === 0 && !isFiltered)
    return (
      <section>
        <h2>The wrong turns</h2>
        <p>{results.length === 2 ? "Both models" : names[0]} got every turn right here.</p>
      </section>
    );
  return (
    <section className="turns">
      <h2>{filter.part === "both" ? "The turns" : "The wrong turns"}</h2>
      <div className="filters">
        <span>
          {thousands(shown)} of {plural(results[0]!.turns.length, "turn")}
        </span>
        {filter.part && (
          <Chosen
            name={
              filter.part === "first" || filter.part === "second"
                ? `${partName(filter.part, names)} right`
                : partName(filter.part, names)
            }
            onRemove={() => onFilter({ ...filter, part: null })}
          />
        )}
        {filter.cause && (
          <Chosen name={CAUSE_NAMES[filter.cause]} onRemove={() => onFilter({ ...filter, cause: null })} />
        )}
      </div>
      {shown === 0 ? (
        <div className="nothing">
          <p>No turns with these two together.</p>
          <Button onClick={() => onFilter({ part: null, cause: null })}>Show all wrong turns</Button>
        </div>
      ) : (
        <table>
          <thead>
            <Heads
              names={names}
              first={
                <>
                  <th scope="col">Turn</th>
                  <th scope="col">Thrown</th>
                </>
              }
            />
          </thead>
          {groups.map(({ title, pairs }) => (
            <tbody key={title}>
              <tr className="group">
                <th colSpan={2 + names.length} scope="rowgroup">
                  {title}: {thousands(pairs.length)}
                </th>
              </tr>
              {pairs.map((pair) => (
                <TurnLine key={pair.id} set={set} pair={pair} isLast={pair.id === last} />
              ))}
            </tbody>
          ))}
        </table>
      )}
    </section>
  );
}

const Chosen = ({ name, onRemove }: { name: string; onRemove: () => void }) => (
  <button type="button" className="chosen" aria-label={`${name}: remove this filter`} onClick={onRemove}>
    {name} <X aria-hidden="true" />
  </button>
);

function TurnLine({ set, pair: { id, turns }, isLast }: { set: SetInfo; pair: TurnPair; isLast: boolean }) {
  const crop = boardCrop(turns);
  return (
    <tr className={`turn${isLast ? " is-chosen" : ""}`}>
      <td>
        <a href={hrefOf(set.name, id)}>
          <svg
            className="thumb"
            viewBox={crop ? `${crop.x} ${crop.y} ${crop.size} ${crop.size}` : "0 0 1000 1000"}
            aria-hidden="true"
          >
            <image href={photoUrl(turns[0]!.picture)} />
          </svg>
          {turnName(id)}
        </a>
      </td>
      <td>{turns[0]!.darts.map((d) => segmentName(d.thrown.segment)).join(" ") || "Nothing"}</td>
      {turns.map((turn, i) => (
        <td key={i}>
          <Briefly cells={briefly(turn)} />
        </td>
      ))}
    </tr>
  );
}

const Briefly = ({ cells }: { cells: Cell[] }) =>
  cells.map(({ right, text }, i) => (
    <Fragment key={i}>
      {i > 0 && " · "}
      {right ? (
        <span className="muted">{text}</span>
      ) : (
        <strong className="wrong">
          <CircleX aria-hidden="true" />
          {text}
        </strong>
      )}
    </Fragment>
  ));
