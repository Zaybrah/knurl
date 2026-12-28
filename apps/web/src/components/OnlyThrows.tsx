/** On a phone that the other home let in, in the place of what it can't do. `by`: see letInBy. */
export function OnlyThrows({ by, setup = false }: { by: string; setup?: boolean }) {
  return (
    <section className="stack" data-testid="only-throws">
      {setup && <p>{by} sets up the next game.</p>}
      <p className="muted">
        <b>This phone can only enter darts here.</b> {by} let it in. For everything else, scan the QR code on the TV at
        your board. No TV there? Then play a new match with a new link.
      </p>
    </section>
  );
}
