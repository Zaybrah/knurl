import { Button } from "@knurl/ui";
import { useSyncExternalStore } from "react";
import type { CountsHere, CountsHereState } from "../counts/computer";
import type { ComputerForPhone, ComputerState } from "../counts/phone";

/** What the phone says about the computer. Only for who tries it: see inAddress.ts. */
function phoneSays({ number, link, by, why }: ComputerState): string {
  const it = `Computer ${number ?? ""}`.trim();
  if (by === "computer") return `${it} looks at the pictures of this phone now.`;
  if (link === "unreachable")
    return `Can't reach ${it.toLowerCase()}, so this phone looks. Put both on the same Wi-Fi, not a guest network.`;
  if (link === "another-model") return `${it} has another camera model, so this phone looks.`;
  if (link !== "ready") return `Connecting to ${it.toLowerCase()}. Until then this phone looks.`;
  if (why === "often") return `${it} kept dropping out, so this phone looks until the next game.`;
  if (why === "slow") return `${it} was too slow, so this phone looks. It tries again when the board is empty.`;
  if (why === "gone") return `${it} gave no answer, so this phone looks. It tries again when the board is empty.`;
  return `This phone looks. During a game ${it.toLowerCase()} does, once the board is empty.`;
}

export function ComputerPanel({ computer }: { computer: ComputerForPhone }) {
  const state = useSyncExternalStore(computer.subscribe, computer.current);
  const { number, asks, isOn, by } = state;
  return (
    <section className="measure stack" aria-label="A computer that looks for this phone" data-testid="computer">
      {asks ? (
        <>
          <p>
            <b>Let computer {number} count the darts?</b>
          </p>
          <p>
            Look at your own computer first. Does it show <b>{number}</b>? If not, choose No.
          </p>
          <p>
            During games this phone then sends it pictures of the board, several a second. They go straight to that
            computer and aren't saved. People at the board can be in view.
          </p>
          <div className="row">
            <Button onClick={() => computer.answer(true)}>Yes</Button>
            <Button onClick={() => computer.answer(false)}>No</Button>
          </div>
        </>
      ) : isOn ? (
        <>
          <p role="status" data-by={by}>
            {phoneSays(state)}
          </p>
          <Button onClick={() => computer.answer(false)}>Only on this phone</Button>
        </>
      ) : (
        <p role="status">
          {number === null
            ? "This phone looks. No computer with that number offers to do it."
            : `This phone looks by itself. To choose computer ${number} after all, load this page again.`}
        </p>
      )}
    </section>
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
