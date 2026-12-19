import { RoomCodeSchema } from "@knurl/protocol";
import { Banner, Button } from "@knurl/ui";
import { ChevronLeft } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, useLocation } from "wouter";
import { createRoom, roomExists } from "../api";

const CELLS = 6;

/** Join by typing the room code shown on the TV. */
export function Join() {
  const [, navigate] = useLocation();
  const [code, setCode] = useState("");
  const [state, setState] = useState<{ kind: "idle" | "joining" } | { kind: "error"; message: string; cells: boolean }>(
    {
      kind: "idle",
    },
  );

  const join = (e: FormEvent) => {
    e.preventDefault();
    const parsed = RoomCodeSchema.safeParse(code.trim());
    if (!parsed.success) {
      setState({
        kind: "error",
        message: "A room code is 4 to 12 letters and digits. Check the code on the TV.",
        cells: true,
      });
      return;
    }
    const c = parsed.data;
    setState({ kind: "joining" });
    roomExists(c).then(
      (exists) => {
        if (exists) navigate(`/r/${c}`);
        else
          setState({
            kind: "error",
            message: `There's no room ${c}. Check the code on the TV and try again.`,
            cells: true,
          });
      },
      (err: unknown) =>
        setState({ kind: "error", message: err instanceof Error ? err.message : String(err), cells: false }),
    );
  };

  const create = () => {
    setState({ kind: "joining" });
    createRoom().then(
      (c) => navigate(`/r/${c}/scoreboard`),
      (err: unknown) =>
        setState({ kind: "error", message: err instanceof Error ? err.message : String(err), cells: false }),
    );
  };

  const chars = code.toUpperCase().slice(0, Math.max(CELLS, code.length));
  const cells = Math.max(CELLS, chars.length);
  return (
    <main className="phone">
      <Link href="/" className="link-back">
        <ChevronLeft aria-hidden="true" /> Back
      </Link>
      <h1 className="phone-title">Join a room</h1>
      <p className="muted">Type the code shown on the TV, or scan its QR code with your phone's camera.</p>
      <form className="stack" onSubmit={join}>
        <label className="label" htmlFor="room-code">
          Room code
        </label>
        <div className="code-input" style={{ ["--cells" as string]: cells }}>
          <div className={`k-code${state.kind === "error" && state.cells ? " is-error" : ""}`} aria-hidden="true">
            {Array.from({ length: cells }, (_, i) => (
              <span key={i} className={i === chars.length ? "is-active" : undefined}>
                {chars[i] ?? ""}
              </span>
            ))}
          </div>
          <input
            id="room-code"
            aria-label="Room code"
            value={code}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            maxLength={12}
            onChange={(e) => {
              setCode(e.target.value.replace(/[^A-Za-z0-9]/g, ""));
              if (state.kind === "error") setState({ kind: "idle" });
            }}
          />
        </div>
        {state.kind === "error" && <Banner tone="bad">{state.message}</Banner>}
        <Button type="submit" variant="primary" size="lg" block disabled={state.kind === "joining" || code.length < 4}>
          {state.kind === "joining" ? (
            <>
              <span className="k-spinner" aria-hidden="true" /> Joining…
            </>
          ) : (
            "Join room"
          )}
        </Button>
      </form>
      <div className="phone-bottom">
        <Button variant="ghost" size="lg" block onClick={create} disabled={state.kind === "joining"}>
          Start a new room
        </Button>
      </div>
    </main>
  );
}
