import { fromSnapshot, toSnapshot } from "@knurl/protocol";
import { enterVisit, newGame, takeout, throwDart, windowState, type GameLog, type Segment } from "@knurl/rules";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { takenBack } from "../undo";
import { NotRight } from "./NotRight";

const start = (computer = false) =>
  newGame({
    ...{ kind: "x01", players: ["Ann", "Bob"], startScore: 40, inMode: "straight", outMode: "double", legs: 1 },
    ...(computer && { computer: { player: 1, average: 40 } }),
  });
const play = (log: GameLog, script: string) =>
  script.split(" ").reduce((g, s) => (s === "|" ? takeout(g) : throwDart(g, { segment: s as Segment })), log);

/** What is on the page: its text, and what can be pressed. */
function shows(log: GameLog, onRemote: boolean) {
  const snapshot = toSnapshot("g1", log);
  const game = windowState(fromSnapshot(snapshot));
  expect(game.finished).toBe(true);
  const html = renderToStaticMarkup(
    <NotRight
      game={game}
      fix={{ selected: null, question: null, answers: [], answer: () => true }}
      says={null}
      connected
      onChoose={() => undefined}
      undo={onRemote ? { back: takenBack(game, false, snapshot.legs)!, press: () => undefined } : null}
    />,
  );
  const text = (s: string) => s.replace(/<[^>]+>/g, "").replaceAll("&#x27;", "'");
  const buttons = [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)];
  return {
    says: text(/<p.*?<\/p>/.exec(html)?.[0] ?? ""),
    can: buttons.filter(([, attributes]) => !attributes!.includes("disabled")).map(([, , inside]) => text(inside!)),
  };
}

describe("under the result", () => {
  it("has the darts of the visit that won", () => {
    const won = play(start(), "S20 S10 D5");
    expect(shows(won, true)).toEqual({
      ...{ says: "Not right? Tap the wrong dart.", can: ["S20 20", "S10 10", "D5 10", "Undo last dart"] },
    });
    expect(shows(won, false).can).toEqual(["S20 20", "S10 10", "D5 10"]);
  });

  it("has only an undo when the computer won, and nothing on a camera phone", () => {
    const lost = play(start(true), "S1 S1 S1 | D20");
    expect(shows(lost, true)).toEqual({ says: "Not right?", can: ["Back to Ann's turn"] });
    expect(shows(lost, false)).toEqual({ says: "", can: [] });
  });

  it("has no darts for a visit that was entered as a total", () => {
    const total = enterVisit(start(), { total: 40, darts: 1 });
    expect(shows(total, true)).toEqual({ says: "Not right?", can: ["Undo last visit"] });
    expect(shows(total, false)).toEqual({ says: "", can: [] });
  });
});
