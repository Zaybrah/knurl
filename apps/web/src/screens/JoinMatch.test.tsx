/** What Bob sees when he opens the link to Ann's match. */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { joinUrl } from "../api";
import {
  dropMatchKey,
  forgetMatch,
  keepBoard,
  keepMatchKey,
  knownBoard,
  matchKey,
  matchKeyWorks,
  takeKeyFrom,
} from "../matchKey";
import { JoinMatchView, MatchOver } from "./JoinMatch";
import { RoomHomeView } from "./RoomHome";

const KEY = "a-key-of-bob-0123456789";
const LINK = "https://knurl.example/m/MATCH#secret";
beforeEach(() => void vi.stubGlobal("location", { origin: "https://knurl.example" }));
afterEach(() => void vi.unstubAllGlobals());
const html = (node: React.ReactNode) =>
  renderToStaticMarkup(<Router ssrPath="/">{node}</Router>).replaceAll("&#x27;", "'");
const page = (more: Partial<Parameters<typeof JoinMatchView>[0]> = {}) =>
  html(
    <JoinMatchView
      room="MATCH"
      found={{ is: "match", match: { name: "Ann's board", joined: false, closed: false } }}
      {...{ state: "idle", leavesOwn: false, link: LINK, isInApp: false, onJoin: () => undefined, ...more }}
    />,
  );

describe("the page behind the link", () => {
  it("says who it is with, and joins only with a name", () => {
    expect(page()).toContain("Play with Ann's board");
    expect(page()).toMatch(/<button[^>]*disabled[^>]*>Join</);
    expect(page()).not.toContain("Your own link");
    expect(page({ leavesOwn: true })).toContain("Your own link stops working when you join.");
    expect(page({ state: { problem: "The other board has that name already." } })).toContain("has that name already");
  });

  it("asks for the browser that people play in, and more so inside another app", () => {
    const first = (view: string) => /<button[^>]*k-btn--primary[^>]*>(.*?)</.exec(view)?.[1];
    expect(page()).toContain("Use the browser you play in,");
    expect([first(page()), page().includes("Copy link")]).toEqual(["Join", true]);
    const inApp = page({ isInApp: true });
    expect(inApp).toContain("This page is open inside another app, such as WhatsApp.");
    expect(inApp).not.toContain("Use the browser you play in,");
    expect(inApp.match(/k-btn--primary/g)).toHaveLength(1);
    // Joining there stays possible.
    expect([first(inApp), inApp.includes(">Join<")]).toEqual(["Copy link", true]);
  });

  it("says when the link was replaced, or the match is over", () => {
    expect(page({ found: { is: "gone" } })).toContain("Ask for a new one.");
    const off = page({ found: { is: "off" } });
    expect(off).toContain("This server doesn't have playing from two homes turned on.");
    expect([off.includes("<button"), off.includes('href="/"')]).toEqual([false, true]);
    const over = page({ found: { is: "match", match: { name: "Ann's board", joined: true, closed: true } } });
    expect(over).toBe(html(<MatchOver room="MATCH" />));
    expect(over).toContain("/r/MATCH/games");
  });
});

describe("the page with the roles", () => {
  const at = { board: 2, names: ["Ann's board", "Bob's board"] as [string, string], playing: false };
  it("names the board, and has a code for more devices there", () => {
    const view = html(<RoomHomeView code="MATCH" at={at} matchKey={KEY} />);
    expect(view).toContain("Match room MATCH · Bob's board");
    expect(view).toContain("Another device at your home?");
    // Nothing that reads the page aloud, or copies its text, has the key.
    expect(view).not.toContain(KEY);
  });

  it("has none on a device that may only throw, and is as always in any other room", () => {
    expect(html(<RoomHomeView code="MATCH" at={{ ...at, guest: true }} matchKey={KEY} />)).not.toContain("Scan this");
    const usual = html(<RoomHomeView code="HOME" at={null} />);
    expect(usual).toContain("Room HOME");
    expect(usual).not.toContain("Scan this");
  });
});

describe("the key of a board in an address", () => {
  afterEach(() => forgetMatch("MATCH"));
  it("stands behind the #, and the device that scans it has it from then on", () => {
    const { pathname, hash } = new URL(joinUrl("MATCH", KEY));
    expect(takeKeyFrom({ pathname, hash })).toBe(true);
    expect(matchKey("MATCH")).toBe(KEY);
    expect(joinUrl("HOME")).toBe("https://knurl.example/r/HOME");
  });

  it("is only taken from the page of a room, and only when it looks like one", () => {
    for (const [pathname, hash] of [
      ["/r/MATCH", ""],
      ["/r/MATCH", "#short"],
      ["/r/MATCH/remote", `#${KEY}`],
      ["/m/MATCH", `#${KEY}`],
    ])
      expect(takeKeyFrom({ pathname: pathname!, hash: hash! }), pathname! + hash!).toBe(false);
    expect(matchKey("MATCH")).toBeUndefined();
  });

  it("doesn't replace a key that works before the server knows it", () => {
    const [good, other] = ["g".repeat(43), "o".repeat(43)];
    const scan = (key: string) => takeKeyFrom({ pathname: "/r/MATCH", hash: `#${key}` });
    keepMatchKey("MATCH", good);
    // Somebody made these up. The good one is still there after the last of them.
    scan(KEY);
    scan(other);
    expect(matchKey("MATCH")).toBe(other);
    dropMatchKey("MATCH");
    expect(matchKey("MATCH")).toBe(good);
    // The same one again is no other one, and one that doesn't work any more doesn't come back.
    scan(good);
    dropMatchKey("MATCH");
    expect(matchKey("MATCH")).toBeUndefined();

    keepMatchKey("MATCH", good);
    scan(KEY);
    matchKeyWorks("MATCH");
    dropMatchKey("MATCH");
    expect(matchKey("MATCH")).toBeUndefined();

    keepMatchKey("MATCH", good);
    scan(KEY);
    forgetMatch("MATCH");
    dropMatchKey("MATCH");
    expect(matchKey("MATCH")).toBeUndefined();
  });

  it("goes when the match is over, and the page still knows at which board it was", () => {
    takeKeyFrom({ pathname: "/r/MATCH", hash: `#${KEY}` });
    keepBoard("MATCH", 2);
    forgetMatch("MATCH");
    expect([matchKey("MATCH"), knownBoard("MATCH")]).toEqual([undefined, 2]);
  });
});
