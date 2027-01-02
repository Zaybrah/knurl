import { Button } from "@knurl/ui";
import { Monitor, Smartphone } from "lucide-react";
import { useRef, useState, useSyncExternalStore } from "react";
import type { CountsHere, CountsHereState } from "../counts/computer";
import type { Computer, ComputerForPhone, ComputerState } from "../counts/phone";

/** A question that just came isn't for a finger that was on its way to something else. */
const SETTLE_MS = 700;

/** How it goes with the computer that somebody chose, or why it stopped. */
export function whereSays(
  { chosen, stopped, link, by, why }: Pick<ComputerState, "chosen" | "stopped" | "link" | "by" | "why">,
  playing: boolean,
): string | null {
  if (!chosen) return stopped === null ? null : `Counting was stopped on computer ${stopped}. This phone counts.`;
  const name = chosen.number === null ? "the computer you chose" : `computer ${chosen.number}`;
  const Name = `${name[0]!.toUpperCase()}${name.slice(1)}`;
  // Also when it's gone by now: it doesn't come back in this game.
  if (playing && by === "phone" && why === "often")
    return `${Name} kept dropping out, so this phone counts until the next game.`;
  if (chosen.number === null) return `${Name} isn't there, so this phone counts.`;
  const gone = `${Name} is gone, so this phone counts. It goes back when the computer is there again.`;
  if (link === "unreachable")
    return `Can't reach ${name}, so this phone counts. Put both on the same Wi-Fi, not a guest network.`;
  if (link === "busy") return `${Name} can't count for more phones, so this phone counts.`;
  if (link === "another-model") return `${Name} has another version of Knurl, so this phone counts. Reload both pages.`;
  if (link === "gone") return gone;
  if (link !== "ready") return `Connecting to ${name}…`;
  if (!playing) return `${Name} counts during games. Until then this phone looks by itself.`;
  if (by === "computer") return `${Name} counts during games. If it stops, this phone goes on.`;
  if (why === "slow") return `${Name} is too slow now, so this phone counts. It tries again when the board is empty.`;
  if (why === "gone") return gone;
  return `${Name} counts once the board is empty. Until then this phone looks by itself.`;
}

/** What the page says for a moment after an answer. */
export function saidText(state: ComputerState): string | null {
  const { said, link, chosen } = state;
  if (!said) return null;
  if (said.is === "no")
    return `This phone goes on counting. You can still choose computer ${said.number} under Camera settings.`;
  return link === "ready"
    ? `Computer ${chosen?.number ?? said.number} counts during games. If it stops, this phone goes on.`
    : whereSays(state, false);
}

/** Nothing goes to the computer before a yes here. `onDone`: the buttons go. */
export function ComputerQuestion({
  computer,
  about: { name, number },
  onDone,
}: {
  computer: ComputerForPhone;
  about: Computer;
  onDone: () => void;
}) {
  const [since] = useState(() => performance.now());
  const answer = (yes: boolean) => {
    if (performance.now() - since < SETTLE_MS) return;
    computer.answer(name, yes);
    onDone();
  };
  return (
    <section
      className="count-question"
      aria-label={`Let computer ${number} count the darts?`}
      data-testid="count-question"
    >
      <p>
        <b>Let computer {number} count the darts?</b>
      </p>
      <p>
        Look at your own computer first. Does it show <b>{number}</b>? If not, choose No.
      </p>
      <p>
        During games this phone then sends it pictures of the board, several a second. They go straight to that computer
        and aren't saved. People at the board can be in view.
      </p>
      <div className="count-question__answers">
        <Button onClick={() => answer(true)}>Yes</Button>
        <Button onClick={() => answer(false)}>No</Button>
      </div>
    </section>
  );
}

/** Under Camera settings. Nothing in a room without a computer that can do it. */
export function WhereItCounts({
  computer,
  state,
  playing,
}: {
  computer: ComputerForPhone;
  state: ComputerState;
  playing: boolean;
}) {
  const { offers, chosen, link } = state;
  const [asked, setAsked] = useState<string | null>(null);
  const choices = useRef<HTMLFieldSetElement>(null);
  const isThere = offers.some((c) => c.name === chosen?.name);
  const all: (Computer | NonNullable<ComputerState["chosen"]>)[] = chosen && !isThere ? [...offers, chosen] : offers;
  const line = whereSays(state, playing);
  if (all.length === 0)
    return line ? (
      <p className="muted" role="status" data-testid="where-line">
        {line}
      </p>
    ) : null;
  const about = offers.find((c) => c.name === asked && c.name !== chosen?.name);
  return (
    <fieldset className="where-it-counts" ref={choices} data-testid="where-it-counts">
      <legend>Where it counts</legend>
      <label>
        <input
          type="radio"
          name="where-it-counts"
          checked={!chosen}
          onChange={() => {
            setAsked(null);
            computer.onPhone();
          }}
        />
        On this phone
      </label>
      {all.map(({ name, number }) => (
        <label key={name}>
          <input type="radio" name="where-it-counts" checked={chosen?.name === name} onChange={() => setAsked(name)} />
          {number === null ? "On the computer you chose" : `On computer ${number}`}
        </label>
      ))}
      {about && (
        <ComputerQuestion
          key={`${about.name} ${about.number}`}
          computer={computer}
          about={about}
          onDone={() => {
            setAsked(null);
            // The button goes, and the choice says what it is now.
            requestAnimationFrame(() => choices.current?.querySelector<HTMLInputElement>("input:checked")?.focus());
          }}
        />
      )}
      {line && (
        <p role="status" data-testid="where-line">
          {line}
        </p>
      )}
      {link === "unreachable" && chosen?.number != null && (
        <Button onClick={() => computer.tryAgain()}>Try again</Button>
      )}
    </fieldset>
  );
}

/**
 * On the camera's picture, once somebody chose a computer. "Computer" stands there whenever pictures can go to it, whatever the
 * camera sees: people at the board have to be able to trust it. `counts`: this page says that darts count now.
 */
export function WhoSign({ state, playing, counts }: { state: ComputerState; playing: boolean; counts: boolean }) {
  const { chosen, by } = state;
  if (!chosen || !playing) return null;
  const isThere = by === "computer";
  if (!isThere && !counts) return null;
  const [text, full] = isThere
    ? [`Computer ${chosen.number ?? ""}`.trim(), `Computer ${chosen.number ?? ""} counts for this phone`]
    : ["Phone counts", "This phone counts by itself now"];
  const Icon = isThere ? Monitor : Smartphone;
  return (
    <p className="who-sign" data-testid="who-sign" data-by={by}>
      <Icon aria-hidden="true" />
      <span aria-hidden="true">{text}</span>
      <span className="k-sr">{full}</span>
    </p>
  );
}

const HERE: Record<Exclude<CountsHereState["is"], "offers">, string> = {
  loading: "Loading the camera model",
  failed: "The camera model doesn't work here",
  taken: "Another tab does this now",
  stopped: "Stopped. To start again, load this page again.",
};
/** On the computer: its number, and how many phones it looks for. */
export function CountsHerePanel({ counts }: { counts: CountsHere }) {
  const { is, number, phones, looks, why } = useSyncExternalStore(counts.subscribe, counts.current);
  return (
    <aside className="counts-here" aria-label="This computer looks for camera phones" data-testid="counts-here">
      {is === "offers" ? (
        <>
          <b>Computer {number ?? "…"}</b>
          <span>
            {phones === 0 ? "No phone yet" : phones === 1 ? "1 phone" : `${phones} phones`} · {looks} pictures
          </span>
          <button type="button" className="counts-here__stop" onClick={() => counts.stop()}>
            Stop
          </button>
        </>
      ) : (
        <span>
          {HERE[is]}
          {why && `: ${why}`}
        </span>
      )}
    </aside>
  );
}
