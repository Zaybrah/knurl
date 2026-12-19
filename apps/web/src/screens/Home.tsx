import { RoomCodeSchema } from "@knurl/protocol";
import { useState, type FormEvent } from "react";
import { useLocation } from "wouter";
import { createRoom, roomExists } from "../api";

export function Home() {
  const [, navigate] = useLocation();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const create = () =>
    run(async () => {
      navigate(`/r/${await createRoom()}/scoreboard`);
    });

  const join = (e: FormEvent) => {
    e.preventDefault();
    const parsed = RoomCodeSchema.safeParse(code.trim());
    if (!parsed.success) {
      setError("A room code is 4 to 12 letters and digits");
      return;
    }
    const c = parsed.data;
    void run(async () => {
      if (await roomExists(c)) navigate(`/r/${c}`);
      else setError(`There is no room ${c}`);
    });
  };

  return (
    <main className="home">
      <h1>Knurl</h1>
      <p>Darts scoring with the phone you already own.</p>
      <section>
        <h2>Start here (TV or laptop)</h2>
        <button type="button" className="primary" onClick={() => void create()} disabled={busy}>
          Create room
        </button>
      </section>
      <section>
        <h2>Join a room (phone)</h2>
        <form onSubmit={join} className="row">
          <input
            aria-label="Room code"
            placeholder="Room code"
            value={code}
            autoCapitalize="characters"
            onChange={(e) => setCode(e.target.value)}
          />
          <button type="submit" disabled={busy}>
            Join
          </button>
        </form>
      </section>
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
