/** Ann is at board 1 and Bob at board 2. */
import type { Member, Role } from "@knurl/protocol";
import { newGame, takeout, throwDart, gameState, type GameConfig, type Segment } from "@knurl/rules";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Router } from "wouter";
import {
  ANSWER_MS,
  answering,
  askingText,
  atBoard,
  canShow,
  deniedText,
  keptText,
  outText,
  questionFor,
  tookOutText,
} from "./boardTexts";
import { DOUBLE_TAP_MS } from "./computersTurn";
import { BoardChoiceView } from "./components/BoardChoice";
import { BoardQuestionBox } from "./components/BoardQuestionBox";

const boards = [
  { board: 1, name: "Ann's board" },
  { board: 2, name: "Bob's board" },
];
let ids = 0;
const member = (role: Role, board?: number, more: Partial<Member> = {}): Member => ({
  ...{ clientId: `c${ids++}`, role },
  ...(board !== undefined && { board }),
  ...more,
});

describe("a device that asks to be at a board", () => {
  const says = (members: Member[], asks: { board: number; from?: number }) => askingText({ members, boards }, asks);
  it("hears who has to say yes, and why it takes a while", () => {
    expect(says([], { board: 2, from: 2 }).title).toBe("Waiting for Bob's board.");
    expect(says([], { board: 2, from: 1 })).toEqual({
      title: "Waiting for Ann's board.",
      line: "Nobody is connected at Bob's board, so somebody at Ann's board has to say yes.",
    });
    expect(says([member("remote", 1)], { board: 2 }).line).toContain("After 2 minutes, Ann's board can say yes too.");
    // A camera phone can't answer.
    expect(says([member("camera", 1)], { board: 2 }).title).toBe("Nobody is connected at the two boards.");
    expect(says([member("remote", 2)], { board: 1 })).toMatchObject({
      title: "Nobody is connected at Ann's board.",
      goHome: true,
    });
  });

  it("sees how many devices are at each board", () => {
    const members = [member("remote", 1), member("scoreboard", 1), member("camera", 2), member("remote")];
    expect([1, 2, 3].map((b) => atBoard(members, b))).toEqual([
      "2 devices connected",
      "1 device connected",
      "Not connected",
    ]);
  });

  it("reads after a no when it can ask again, and after three that it can't", () => {
    const no = (times: number, isOver = false, more: object = {}, role: Role = "remote") =>
      deniedText({ by: 2, times, ...more }, boards, role, isOver);
    expect(no(1)).toEqual({ title: "Bob's board said no.", line: "You can ask again in a minute.", again: true });
    expect(no(1, true).line).toBe("You can ask again now.");
    expect(no(2).line).toBe("You can ask one more time, in a minute.");
    expect(no(2, true).line).toBe("You can ask one more time.");
    expect(no(3, true)).toMatchObject({ title: "You can't ask again in this match.", again: false });
    const out = no(1, false, { out: true });
    expect(out.title).toBe("Bob's board took this phone out.");
    expect(out.line).toContain("Darts that you enter here don't count any more.");
    expect(no(1, false, { out: true }, "scoreboard")).toMatchObject({ line: "It still shows the score.", again: true });
  });
});

describe("the page of a device without a board", () => {
  const page = (more: Partial<Parameters<typeof BoardChoiceView>[0]> = {}, me: Partial<Member> = {}) => {
    const html = renderToStaticMarkup(
      <Router ssrPath="/">
        <BoardChoiceView
          {...{ role: "remote", isOver: false, first: 1, onChoose: () => undefined, onAgain: () => undefined }}
          room={{ clientId: "me", members: [{ ...member("remote"), clientId: "me", ...me }], boards, denied: null }}
          {...more}
        />
      </Router>,
    ).replaceAll("&#x27;", "'");
    return {
      html,
      buttons: [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(([, b]) => b!.replace(/<[^>]+>/g, " ").trim()),
    };
  };
  const denied = { by: 2, times: 1, until: 0 };
  const room = { clientId: "me", members: [], boards, denied };

  it("offers both boards, the likely one first, and only one before somebody has joined", () => {
    expect(page().buttons.map((b) => b.split("  ")[0])).toEqual(["Ann's board", "Bob's board"]);
    expect(page({ first: 2 }).buttons[0]).toContain("Bob's board");
    const alone = [boards[0]!, { board: 2, name: "" }];
    expect(page({ room: { ...room, denied: null, boards: alone } }).buttons).toHaveLength(1);
  });

  it("has a way back while it waits, and nothing to press in the minute after a no", () => {
    expect(page({}, { asks: { board: 2, from: 2 } }).buttons).toEqual(["Choose again"]);
    expect(page({ room }).buttons).toEqual([]);
    expect(page({ room, isOver: true }).buttons).toEqual(["Choose a board"]);
    expect(page({ room, onWatch: () => undefined }).buttons).toEqual(["Only show the score"]);
    const last = page({ room: { ...room, denied: { ...denied, times: 3 } }, isOver: true });
    expect([last.buttons, last.html.includes("Go to Knurl")]).toEqual([[], true]);
  });
});

describe("the question at a board", () => {
  const ask = (board: number, members: Member[], guest: Parameters<typeof questionFor>[0]["guest"] = null) =>
    questionFor({ clientId: "me", members, boards, board, guest });
  const phone = (board: number, from: number, role: Role = "remote") =>
    member(role, undefined, { asks: { board, from } });
  const guest = { id: "it", role: "camera", connected: false } as const;

  it("is about a device that wants to join, here or at the other board", () => {
    expect(ask(2, [phone(2, 2)])).toMatchObject({ text: "A phone wants to join Bob's board.", more: "Is it yours?" });
    expect(ask(2, [phone(2, 2, "scoreboard")])).toMatchObject({ text: "A TV wants to join Bob's board." });
    expect(ask(1, [phone(2, 1)])).toMatchObject({
      is: "join",
      board: 2,
      more: "Nobody is connected there. Is it theirs?",
    });
    expect(ask(1, [phone(2, 2)])).toBeNull();
    expect(ask(1, [])).toBeNull();
    // Its own question is no question for itself.
    expect(ask(1, [{ ...phone(1, 1), clientId: "me" }])).toBeNull();
    expect(questionFor({ clientId: "me", members: [phone(2, 2)], boards, board: undefined, guest: null })).toBeNull();
  });

  it("first asks about the one that is in already, at both boards", () => {
    expect(ask(2, [phone(2, 2)], guest)).toEqual({
      ...{ is: "ours", id: "it" },
      text: "Ann's board let a camera phone in at your board while you were away.",
      more: "It can enter scores for you. Is it yours?",
    });
    expect(ask(2, [], { ...guest, role: "scoreboard" })).toMatchObject({ more: "Is it yours?" });
    expect(ask(1, [phone(2, 1)], guest)).toMatchObject({ is: "first", guest: "it" });
    expect(ask(1, [phone(2, 1)], guest)!.more).toContain("The first one isn't connected now.");
    // About its own board the first home answers as always.
    expect(ask(1, [phone(1, 1)], guest)).toMatchObject({ is: "join", board: 1 });
    expect(ask(1, [], guest)).toBeNull();
  });

  it("has two buttons, and says when to ask them first", () => {
    const html = (q: Parameters<typeof BoardQuestionBox>[0]["question"], connected = true) =>
      renderToStaticMarkup(
        <BoardQuestionBox question={q} onTv={false} connected={connected} onAnswer={() => undefined} />,
      );
    expect(html(ask(1, [phone(2, 1)])!)).toContain("Not sure? Ask them first.");
    expect(html(ask(2, [phone(2, 2)])!)).not.toContain("Not sure?");
    const first = html(ask(1, [phone(2, 1)], guest)!);
    expect(first).toMatch(/Take the first one out.*Keep the first one/);
    // Without a connection nobody would hear the answer.
    const off = (h: string) => [...h.matchAll(/<button[^>]*disabled/g)].length;
    expect([off(first), off(html(ask(1, [phone(2, 1)], guest)!, false))]).toEqual([0, 2]);
  });

  it("takes no answer in the first moment of each new question, and a busy room doesn't begin that again", () => {
    let at = 0;
    const answers = answering(() => at);
    const [one, two] = [phone(2, 1), phone(2, 1)];
    const first = ask(1, [one], guest)!;
    answers.shows(first);
    expect(answers.canAnswer()).toBe(false);
    at = DOUBLE_TAP_MS - 1;
    // The same one again, with another list of devices, and the other one connected or not.
    answers.shows(ask(1, [one, member("remote", 1)], { ...guest, connected: true })!);
    expect(answers.canAnswer()).toBe(false);
    at = DOUBLE_TAP_MS;
    expect(answers.canAnswer()).toBe(true);
    // The first one is out, and now it's about whether the same phone may come in.
    answers.shows(ask(1, [one])!);
    expect(answers.canAnswer()).toBe(false);
    at += DOUBLE_TAP_MS;
    expect(answers.canAnswer()).toBe(true);
    // Another phone in the place of that one.
    answers.shows(ask(1, [two])!);
    expect(answers.canAnswer()).toBe(false);
    // The same phone asks for the other board: "Is it yours?" instead of "Is it theirs?".
    at += DOUBLE_TAP_MS;
    answers.shows(ask(1, [{ ...two, asks: { board: 1, from: 1 } }])!);
    expect(answers.canAnswer()).toBe(false);
  });

  it("takes one answer to a question while that is on its way", () => {
    let at = 0;
    const answers = answering(() => at);
    const first = ask(1, [phone(2, 1)], guest)!;
    answers.shows(first);
    at = DOUBLE_TAP_MS;
    answers.answered();
    at += ANSWER_MS - 1;
    // The room says something else in between.
    answers.shows({ ...first });
    expect(answers.canAnswer()).toBe(false);
    // It was lost.
    at += 1;
    expect(answers.canAnswer()).toBe(true);
    // The next question has nothing to do with that answer.
    answers.answered();
    answers.shows(ask(1, [phone(2, 1)])!);
    at += DOUBLE_TAP_MS;
    expect(answers.canAnswer()).toBe(true);
  });

  it("waits on a remote while somebody is tapping a turn there", () => {
    const config = { kind: "x01", players: ["Ann", "Bob"], startScore: 501, inMode: "straight", outMode: "double" };
    const play = (...darts: (Segment | "|")[]) =>
      gameState(
        darts.reduce(
          (log, s) => (s === "|" ? takeout(log) : throwDart(log, { segment: s })),
          newGame({ ...config, legs: 1, boards: [1, 2] } as GameConfig),
        ),
      );
    const [join, ours] = [ask(1, [phone(1, 1)])!, ask(2, [], guest)!];
    expect([canShow(join, null, 1), canShow(join, play(), 1), canShow(join, play("S1", "|"), 1)]).toEqual([
      ...[true, false, true],
    ]);
    // That one is throwing for them already.
    expect([canShow(ours, play("|"), 2), canShow(ours, play("|", "S1"), 2)]).toEqual([true, false]);
  });
});

it("says what happened to a device that was taken out, on both sides", () => {
  expect(outText("remote", boards, 1)).toBe("Bob's board took out the phone that you let in.");
  expect(outText("scoreboard", boards, 2)).toBe("Ann's board took out the TV that it let in at your board.");
  expect([outText("remote", null, 1), outText("remote", boards, undefined)]).toEqual([null, null]);
  expect(tookOutText("camera", boards, 1)).toBe("The phone is out at Bob's board.");
  // Without a name yet.
  expect(tookOutText("camera", [{ board: 2, name: "" }], 1)).toBe("The phone is out at The other board.");
  expect(tookOutText("scoreboard", boards, 2)).toBe("The TV is out.");
  expect(tookOutText("remote", boards, 2)).toContain("check your last visit");
  // Somebody was first.
  expect(keptText(true, boards, 1)).toBe("Bob's board has said that it's theirs, so it stays.");
  expect(keptText(true, boards, 2)).toBe("Somebody at your board has said that it's yours, so it stays.");
  expect(keptText(false, boards, 1)).toBe("Somebody else answered just before you.");
});
