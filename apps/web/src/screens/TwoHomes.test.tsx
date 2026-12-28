/** The page in the room of a match. Ann made it at board 1, and Bob is at board 2. */
import type { Role } from "@knurl/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { boardNameFor } from "../boardName";
import { IsIn, TwoHomesLink } from "../components/TwoHomesLink";
import { notHereYet, whoWaits } from "../homes";
import { atMatch, makeMatch, playAtHome, refusal, type AtMatch } from "../matchApi";
import { InMatchView, LinkWaitsView } from "./TwoHomes";

const nothing = () => undefined;
const LINK = "https://knurl.example/m/MATCH#secret";
function page(at: Partial<AtMatch> = {}, more: { link?: string | undefined; canMakeLink?: boolean; role?: Role } = {}) {
  const html = renderToStaticMarkup(
    <InMatchView
      at={{ board: 1, names: ["Ann's board", null], playing: false, ...at }}
      problem={null}
      link={"link" in more ? more.link : LINK}
      canMakeLink={more.canMakeLink ?? true}
      {...{ onNewLink: nothing, onSetUp: nothing, onHome: nothing, onStop: nothing, onOut: nothing, said: null }}
      role={more.role ?? "remote"}
    />,
  );
  const buttons = [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)];
  return {
    text: html
      .replace(/<[^>]+>/g, " ")
      .replaceAll("&#x27;", "'")
      .replace(/\s+/g, " "),
    html,
    on: buttons.filter(([, attributes]) => !attributes!.includes("disabled")).map(([, , label]) => label),
    all: buttons.map(([, , label]) => label),
  };
}

describe("the page in the room of a match", () => {
  it("has the link until somebody has joined, and then a game can be set up", () => {
    expect(page().html).toContain(LINK);
    expect(page().text).toContain("Waiting for the other home…");
    const joined = page({ names: ["Ann's board", "Bob's board"] });
    expect(joined.text).toContain("Bob's board is in. You can set up a game.");
    expect([joined.html.includes(LINK), joined.all[0]]).toEqual([false, "Set up a game"]);
  });

  it("keeps the link for a home that loses it, on the device where somebody made it", () => {
    const names: AtMatch["names"] = ["Ann's board", "Bob's board"];
    expect(page({ names }).text).toContain("Did they lose the link? Send it again.");
    expect(page({ names, playing: true }).on).toContain("Copy link");
    expect(page({ names }, { link: undefined }).all).not.toContain("Copy link");
    expect(page({ names, board: 2 }).all).not.toContain("Copy link");
    expect(page().text).not.toContain("Did they lose the link?");
  });

  it("only offers a new link on a device that came from the own room", () => {
    expect(page({}, { link: undefined }).all).toContain("Make a new link");
    expect(page({}, { link: undefined, canMakeLink: false }).all).not.toContain("Make a new link");
  });

  it("lets both homes stop, and only the first one go home, between games", () => {
    const names: AtMatch["names"] = ["Ann's board", "Bob's board"];
    const on = ["Set up a game", "Play at home again", "Stop playing from two homes"];
    expect(page({ names }, { link: undefined }).on).toEqual(on);
    expect(page({ names, board: 2 }).on).toEqual(["Set up a game", "Stop playing from two homes"]);
    expect(page({ names, board: 2 }).text).toContain("Ann's board is in.");
    const during = page({ names, playing: true }, { link: undefined });
    expect(during.on).toEqual(["Set up a game"]);
    expect(during.text).toContain("You can do this between games.");
  });

  it("has no buttons on a device that may only throw", () => {
    const { all, text } = page({ names: ["Ann's board", "Bob's board"], board: 2, guest: true });
    expect(all).toEqual([]);
    expect(text).toContain("Ann's board let it in.");
    const tv = page({ names: ["Ann's board", "Bob's board"], board: 2, guest: true }, { role: "scoreboard" });
    expect([tv.all, tv.text.includes("This TV only shows the score here.")]).toEqual([[], true]);
  });

  it("lets the first home take out what it let in, also during a game", () => {
    const at = {
      names: ["Ann's board", "Bob's board"] as AtMatch["names"],
      letIn: { id: "it", role: "camera" as const },
    };
    expect(page({ ...at, playing: true }).on).toContain("Take it out");
    expect(page(at).text).toContain("You let a camera phone in at Bob's board.");
    // At the other board that is a question, on their remotes and TVs.
    expect(page({ ...at, board: 2 }).all).not.toContain("Take it out");
  });
});

describe("while a match waits and this home plays in its own room", () => {
  const view = (other: string | null, link?: string) => {
    const html = renderToStaticMarkup(
      <LinkWaitsView {...{ other, link, problem: null, onGo: nothing, onNewLink: nothing }} />,
    ).replaceAll("&#x27;", "'");
    return { html, all: [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(([, label]) => label) };
  };
  it("the page has the link on the device that knows it, and a new one everywhere", () => {
    expect(view(null, LINK).html).toContain("Your link still waits for the other home.");
    expect(view(null, LINK).all).toEqual(["Go to the match room", "Copy link", "Make a new link"]);
    expect(view(null).all).toEqual(["Go to the match room", "Make a new link"]);
    // The link has done its work, and a new one can't be made any more.
    expect(view("Bob's board", LINK).all).toEqual(["Play with Bob's board"]);
  });

  it("says that the other home is in, only when it is, and not during a game or between its legs", () => {
    const bob = { name: "Bob's board", connected: true };
    expect(whoWaits(bob, null)).toBe("Bob's board");
    expect(whoWaits(bob, { finished: true })).toBe("Bob's board");
    expect(whoWaits(bob, { finished: false })).toBeNull();
    const away = { ...bob, connected: false };
    expect([whoWaits(away, null), whoWaits(null, null)]).toEqual([null, null]);
    // It only just went. That doesn't bring it up during a game, or for a match that is over.
    expect(whoWaits(away, null, true)).toBe("Bob's board");
    expect([whoWaits(away, { finished: false }, true), whoWaits(null, null, true)]).toEqual([null, null]);
    const banner = renderToStaticMarkup(<IsIn code="HOME" name="Bob's board" />).replaceAll("&#x27;", "'");
    expect(banner).toContain("Bob's board is in and waits for you.");
    expect(banner).toContain("Play with Bob's board");
  });

  it("tells the home that joined that the first one isn't here yet, and not at every short break", () => {
    const ann = { board: 1, name: "Ann's board", isThere: false, canEnter: false };
    const text = "Ann's board isn't here yet. They get a message that you're in.";
    const say = (gone: boolean, seen: boolean, board = 2, other: typeof ann | null = ann) =>
      notHereYet(other, board, { gone, seen });
    expect([say(false, false), say(true, true)]).toEqual([text, text]);
    expect([say(false, true), say(true, true, 1), say(true, true, 2, null)]).toEqual([null, null, null]);
    expect(say(true, false, 2, { ...ann, isThere: true })).toBeNull();
  });
});

it("the link to it is only there on a server that has it, and says with whom a match waits", () => {
  const html = (room: Partial<Parameters<typeof TwoHomesLink>[0]["room"]>) =>
    renderToStaticMarkup(
      <Router ssrPath="/">
        <TwoHomesLink
          code="HOME"
          role="remote"
          room={{ twoHomes: true, waiting: null, boards: null, board: undefined, ...room }}
        />
      </Router>,
    );
  expect(html({ twoHomes: false })).toBe("");
  expect(html({})).toMatch(/\/r\/HOME\/two-homes\/remote.*Play from two homes/);
  expect(html({ waiting: { connected: false } })).toContain("Your link for the other home");
  // Also when nobody of that home is connected now.
  expect(html({ waiting: { name: "Bob", connected: false } })).toContain("Play with Bob");
  const boards = [{ board: 1, name: "Ann's board" }];
  expect(html({ boards })).toBe("");
  expect(html({ boards, board: 1 })).not.toBe("");
});

it("names the board after who played here last, when that fits", () => {
  const names = [undefined, "", "Gerrit", "Bartholomeus", "Bartholomeus Jan"].map((n) => boardNameFor(n));
  expect(names).toEqual(["Our board", "Our board", "Gerrit's board", "Bartholomeus's board", "Our board"]);
});

describe("asking the server", () => {
  afterEach(() => void vi.unstubAllGlobals());
  const answers = (status: number, body?: object) => {
    const asked: [string, RequestInit][] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      asked.push([url, init]);
      return Promise.resolve(new Response(body && JSON.stringify(body), { status }));
    });
    return asked;
  };

  it("sends keys in the body and never in the address", async () => {
    const asked = answers(200, { board: 1 });
    expect(await atMatch("MATCH", "the-key")).toEqual({ board: 1 });
    expect(asked[0]![0]).toBe("/api/matches/at");
    expect(asked[0]![1].body).toBe('{"room":"MATCH","key":"the-key"}');
    answers(204);
    expect(await playAtHome("MATCH", "the-key")).toBeUndefined();
  });

  it("says why it didn't work", async () => {
    const why = async (status: number, body?: object) => {
      answers(status, body);
      return makeMatch("HOME", "Ann").then(() => "", refusal);
    };
    expect(await why(409, { reason: "playing" })).toBe("You can do this between games.");
    expect(await why(404, { reason: "off" })).toBe("This server doesn't have playing from two homes turned on.");
    expect(await why(409, { reason: "something new" })).toBe("That didn't work. Try again.");
    expect(await why(429)).toContain("Try again in a minute");
    expect(await why(429, { reason: "something new" })).toContain("Try again in a minute");
    expect(await why(404, { error: "x" })).toContain("isn't at a board");
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("no network")));
    expect(await makeMatch("HOME", "Ann").catch(refusal)).toContain("Cannot reach");
  });
});
