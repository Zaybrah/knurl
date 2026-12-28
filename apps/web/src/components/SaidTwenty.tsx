import { Button } from "@knurl/ui";
import { clock } from "../clock";

/** Under Camera settings, while it counts because somebody said which number is the 20: the way back from a wrong one. */
export const SaidTwenty = ({ at, onAgain }: { at: number; onAgain: () => void }) => (
  <div className="said-twenty" data-testid="said-twenty">
    <p className="muted">
      Somebody said at {clock(at)} which number is the 20. Are all the scores wrong? Then let the phone ask again.
    </p>
    <Button onClick={onAgain}>Ask again</Button>
  </div>
);
