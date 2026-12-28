import { Link } from "wouter";
import { MatchError, refusal } from "../matchApi";

/** For somebody who has the address of a page about a match, on a server that doesn't have them. */
export function MatchesOff() {
  return (
    <>
      <p>{refusal(new MatchError("off"))}</p>
      <Link href="/" className="k-btn k-btn--primary k-btn--block">
        Go to Knurl
      </Link>
    </>
  );
}
