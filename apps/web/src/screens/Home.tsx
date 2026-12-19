import { useState, type FormEvent } from "react";
import { useLocation } from "wouter";
import { createRoom, roomExists } from "../api";

export function Home() {
  const [, navigate] = useLocation();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      navigate(`/r/${await createRoom()}/scoreboard`);
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
      setBusy(false);
    }
  };

  const join = async (e: FormEvent) => {
    e.preventDefault();
    const c = code.trim().toUpperCase();
    if (!c) return;
    if (await roomExists(c)) navigate(`/r/${c}`);
    else setError(`There is no room ${c}`);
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
        <form onSubmit={(e) => void join(e)} className="row">
          <input
            aria-label="Room code"
            placeholder="Room code"
            value={code}
            autoCapitalize="characters"
            maxLength={12}
            onChange={(e) => setCode(e.target.value)}
          />
          <button type="submit">Join</button>
        </form>
      </section>
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
