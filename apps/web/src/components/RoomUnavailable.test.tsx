/** What a device reads when the match is over. */
import type { Role } from "@knurl/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { Router } from "wouter";
import { keepBoard } from "../matchKey";
import { RoomUnavailable } from "./RoomUnavailable";

afterEach(() => keepBoard("MATCH", null));

it("says where to go to a device of the first home that came in with the QR code", () => {
  const page = (board: number | null, role: Role = "remote") => {
    keepBoard("MATCH", board);
    return renderToStaticMarkup(
      <Router ssrPath="/">
        <RoomUnavailable code="MATCH" status="match-over" move={null} role={role} />
      </Router>,
    ).replaceAll("&#x27;", "'");
  };
  expect(page(1)).toContain("Scan the QR code on your TV.");
  expect(page(1, "scoreboard")).toContain("Type the code of your own room. It's on your other devices.");
  expect(page(1)).toContain("Type a code");
  // One that nobody let in can be from anywhere.
  expect(page(null)).toContain("The match room is closed.");
  expect(page(null)).not.toContain("your own room");
  // The other home has the link.
  expect(page(2)).toContain("With the old link you can still see the games.");
});
