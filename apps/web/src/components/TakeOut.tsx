import type { Role } from "@knurl/protocol";
import { Button } from "@knurl/ui";
import { askTakeOut, letInText } from "../boardTexts";

/** At the first home, as long as nobody at the other board has said that the device is theirs. `name`: of that board. */
export function TakeOut({ role, name, onOut }: { role: Role; name: string; onOut: () => void }) {
  return (
    <section className="stack" data-testid="take-out">
      <p>{letInText(role, name)}</p>
      <Button onClick={() => confirm(askTakeOut(role, name)) && onOut()}>Take it out</Button>
    </section>
  );
}
