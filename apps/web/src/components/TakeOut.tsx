import type { Role } from "@knurl/protocol";
import { Button } from "@knurl/ui";
import { useEffect, useState } from "react";
import { ANSWER_MS, askTakeOut, letInText } from "../boardTexts";

/** At the first home, as long as nobody at the other board has said that the device is theirs. `name`: of that board. */
export function TakeOut({ role, name, onOut }: { role: Role; name: string; onOut: () => void }) {
  // Somebody pressed it, and the answer is on its way. A second one would hear that somebody else was first.
  const [isBusy, setBusy] = useState(false);
  useEffect(() => {
    if (!isBusy) return;
    const timer = setTimeout(() => setBusy(false), ANSWER_MS);
    return () => clearTimeout(timer);
  }, [isBusy]);
  return (
    <section className="stack" data-testid="take-out">
      <p>{letInText(role, name)}</p>
      <Button
        disabled={isBusy}
        onClick={() => {
          if (!confirm(askTakeOut(role, name))) return;
          setBusy(true);
          onOut();
        }}
      >
        Take it out
      </Button>
    </section>
  );
}
