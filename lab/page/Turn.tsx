import { ArrowLeft, ArrowRight, Check, ChevronLeft, CircleX } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { boardCrop, closeUp, guessedBy, isInside, isWrong, marksOf, rowsOf, wiresOf } from "../src/places";
import type { SetInfo } from "../src/server";
import { type Cell, cellOf, CAUSE_NAMES, extraCell, segmentName, turnName, turnSays, type TurnPair } from "../src/view";
import { photoUrl } from "./api";
import { DrawnBoard } from "./DrawnBoard";
import { hrefOf } from "./hooks";
import { Photo } from "./Photo";
import { Heads } from "./Results";
import { Sign } from "./signs";

/** What shows on the photo and the board. It stays for the next turn. */
export interface Shows {
  thrown: boolean;
  models: [boolean, boolean];
  wires: boolean;
  whole: boolean;
}

export const SHOWS: Shows = { thrown: true, models: [true, true], wires: false, whole: false };

export function Turn({
  set,
  names,
  pair,
  order,
  shows,
  onShows,
}: {
  set: SetInfo;
  names: string[];
  pair: TurnPair;
  /** The turns that the arrows go through. */
  order: TurnPair[];
  shows: Shows;
  onShows: (shows: Shows) => void;
}) {
  const { id, turns } = pair;
  const rows = useMemo(() => rowsOf(turns), [turns]);
  const all = useMemo(() => marksOf(turns, rows), [turns, rows]);
  const firstWrong = Math.max(
    0,
    rows.findIndex((r) => isWrong(turns, r)),
  );
  const [chosenIn, setChosenIn] = useState({ id, row: firstWrong });
  const chosen = chosenIn.id === id ? chosenIn.row : firstWrong;
  const choose = (row: number) => setChosenIn({ id, row });
  /** While somebody holds 0. */
  const [isBare, setIsBare] = useState(false);
  const nth = order.findIndex((p) => p.id === id);
  const go = (by: number) => {
    const next = order[nth + by];
    // Not in the browser's history: Back goes to the list, however many turns somebody saw.
    if (nth >= 0 && next) location.replace(hrefOf(set.name, next.id));
  };
  const back = () => (location.href = hrefOf(set.name));
  const toggle = {
    1: () => onShows({ ...shows, thrown: !shows.thrown }),
    2: () => onShows({ ...shows, models: [!shows.models[0], shows.models[1]] }),
    3: () => names.length > 1 && onShows({ ...shows, models: [shows.models[0], !shows.models[1]] }),
    4: () => onShows({ ...shows, wires: !shows.wires }),
    f: () => onShows({ ...shows, whole: !shows.whole }),
  };

  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || isTyping(e.target)) return;
      const keys: Record<string, () => unknown> = {
        ...toggle,
        F: toggle.f,
        ArrowRight: () => go(1),
        ArrowLeft: () => go(-1),
        ArrowDown: () => choose(Math.min(rows.length - 1, chosen + 1)),
        ArrowUp: () => choose(Math.max(0, chosen - 1)),
        Escape: back,
        0: () => setIsBare(true),
      };
      const does = keys[e.key];
      if (!does) return;
      e.preventDefault();
      does();
    };
    const letGo = (e: KeyboardEvent) => e.key === "0" && setIsBare(false);
    const leave = () => setIsBare(false);
    addEventListener("keydown", press);
    addEventListener("keyup", letGo);
    addEventListener("blur", leave);
    return () => {
      removeEventListener("keydown", press);
      removeEventListener("keyup", letGo);
      removeEventListener("blur", leave);
    };
  });
  // The next two are there at once.
  useEffect(() => {
    for (const next of order.slice(nth + 1, nth + 3)) new Image().src = photoUrl(next.turns[0]!.picture);
  }, [order, nth]);

  const marks = all.filter((m) => !isBare && (m.who === "thrown" ? shows.thrown : shows.models[m.who]));
  const wires = turns.map((t) => (t.seen.boardFound ? wiresOf(t.seen.calibration) : []));
  const seenWires = (on: boolean) => wires.map((w, i) => (on && !isBare && shows.models[i as 0 | 1] ? w : []));
  const [turn] = turns as [(typeof turns)[0]];
  const crop = boardCrop(turns);
  const isCropped = crop !== null && !shows.whole && all.every((m) => !m.photo || isInside(crop, m.photo));
  const of = all.filter((m) => m.row === chosen);
  const middle = (of.find((m) => m.who === "thrown") ?? of[0])?.photo;
  const close = middle ? closeUp(turns, middle) : null;
  const row = rows[chosen];
  const isOff = row && "dart" in row && turns.some((t) => t.darts[row.dart]!.cause === "wrong-segment");
  const says = turnSays(turns, names);
  const thrown = turn.darts.map((d) => segmentName(d.thrown.segment)).join(", ") || "nothing";
  return (
    <main className="one-turn">
      <header>
        <a className="k-btn k-btn--ghost" href={hrefOf(set.name)}>
          <ChevronLeft aria-hidden="true" /> All wrong turns
        </a>
        <h1>
          {turnName(id)}, {set.name}
        </h1>
        {nth >= 0 && (
          <span className="muted">
            {nth + 1} of {order.length}
          </span>
        )}
        <button type="button" className="k-btn" disabled={nth <= 0} onClick={() => go(-1)}>
          <ArrowLeft aria-hidden="true" /> Previous
        </button>
        <button type="button" className="k-btn" disabled={nth < 0 || nth >= order.length - 1} onClick={() => go(1)}>
          Next <ArrowRight aria-hidden="true" />
        </button>
      </header>
      <p className="says" role="status">
        {says}
      </p>
      <div className="one-turn__parts">
        <Photo
          sha256={turn.picture}
          file={turn.file}
          label={`${turnName(id)}. Thrown: ${thrown}. ${says}`}
          crop={isCropped ? crop : null}
          marks={marks}
          wires={seenWires(shows.wires)}
          onChoose={choose}
        />
        <div className="one-turn__side">
          <div className="one-turn__pictures">
            <DrawnBoard marks={marks} onChoose={choose} />
            {close ? (
              <Photo
                sha256={turn.picture}
                file={turn.file}
                label="Close-up of the chosen dart"
                crop={close}
                marks={marks}
                wires={seenWires(shows.wires || isOff === true)}
              />
            ) : (
              <div className="photo photo--gone">
                <p>
                  {middle
                    ? "Nobody knows where the board is in this photo, so there is no close-up."
                    : "There is no dart here to look at from close by."}
                </p>
              </div>
            )}
          </div>
          <Table names={names} pair={pair} rows={rows} chosen={chosen} onChoose={choose} truth={set.truth} />
        </div>
      </div>
      <div className="switches">
        <Switch on={shows.thrown} press={toggle[1]} keys="1">
          <Sign who="thrown" /> Thrown
        </Switch>
        {names.map((name, i) => (
          <Switch key={i} on={shows.models[i as 0 | 1]} press={i === 0 ? toggle[2] : toggle[3]} keys={String(i + 2)}>
            <Sign who={i as 0 | 1} /> {name}
          </Switch>
        ))}
        <Switch on={shows.wires} press={toggle[4]} keys="4">
          Wires
        </Switch>
        <Switch on={!isCropped} press={toggle.f} keys="F">
          Whole photo
        </Switch>
        <span className="muted">Hold 0 for the photo without signs</span>
      </div>
    </main>
  );
}

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.matches("input, select, textarea, [contenteditable]");

function Switch({
  on,
  press,
  keys,
  children,
}: {
  on: boolean;
  press: () => unknown;
  keys: string;
  children: React.ReactNode;
}) {
  return (
    <button type="button" className="switch" aria-pressed={on} aria-keyshortcuts={keys} onClick={press}>
      {children} <kbd>{keys}</kbd>
    </button>
  );
}

function Table({
  names,
  pair: { turns },
  rows,
  chosen,
  onChoose,
  truth,
}: {
  names: string[];
  pair: TurnPair;
  rows: ReturnType<typeof rowsOf>;
  chosen: number;
  onChoose: (row: number) => void;
  truth: string;
}) {
  const darts = turns[0]!.darts.length;
  const guessed = guessedBy(turns);
  return (
    <div className="one-turn__table">
      <div className="one-turn__rows">
        <table>
          <thead>
            <Heads
              names={names}
              first={
                <>
                  <th scope="col">
                    <span className="k-sr">Dart</span>
                  </th>
                  <th scope="col">Thrown</th>
                </>
              }
            />
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r} className={r === chosen ? "is-chosen" : ""} onClick={() => onChoose(r)}>
                <th scope="row">
                  <button type="button" aria-pressed={r === chosen}>
                    {"dart" in row ? (
                      <>
                        <span className="k-sr">Show dart </span>
                        {r + 1}
                      </>
                    ) : (
                      <>
                        <span className="k-sr">Show a dart that isn't there</span>
                        <span aria-hidden="true">–</span>
                      </>
                    )}
                  </button>
                </th>
                <td>{"dart" in row ? segmentName(turns[0]!.darts[row.dart]!.thrown.segment) : "Nothing"}</td>
                {turns.map((turn, i) => {
                  if ("extra" in row) {
                    const tip = row.extra[i];
                    const segment = typeof tip === "number" && turn.seen.tips[tip]!.segment;
                    return <td key={i}>{segment && <Says cell={extraCell(segment)} />}</td>;
                  }
                  // Over all of its darts.
                  if (!turn.seen.boardFound)
                    return r > 0 ? null : (
                      <td key={i} rowSpan={darts}>
                        <Says cell={{ right: false, text: CAUSE_NAMES["no-board"] }} />
                      </td>
                    );
                  return (
                    <td key={i}>
                      <Says cell={cellOf(turn, row.dart)} />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted">
        {truth}. {turns[0]!.file}
        {guessed !== null &&
          `. Nobody marked the board in this photo. On the drawn board the cross stands where ${names[guessed]}'s wires put it. The photo and the table are right.`}
      </p>
    </div>
  );
}

const Says = ({ cell: { right, text } }: { cell: Cell }) => (
  <span className={right ? "right" : "wrong"}>
    {right ? <Check aria-label="Right:" /> : <CircleX aria-label="Wrong:" />}
    {text}
  </span>
);
