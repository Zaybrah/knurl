import { describe, expect, it } from "vitest";
import { ClientErrorReportSchema, routePattern, scrubPaths } from "./index";

describe("client error reports", () => {
  it.each([
    ["/", "/"],
    ["/join", "/join"],
    ["/privacy", "/privacy"],
    ["/training", "/training"],
    ["/training/phone", "/training/phone"],
    ["/training/phone/x", "other"],
    ["/send-darts", "/send-darts"],
    ["/camera-test", "/camera-test"],
    ["/speed-test", "/speed-test"],
    ["/computer-test", "/computer-test"],
    ["/r/K7QP2M", "/r/:code"],
    ["/r/K7QP2M/scoreboard", "/r/:code/scoreboard"],
    ["/r/k7qp2m/remote/", "/r/:code/remote"],
    ["/r/K7QP2M/camera", "/r/:code/camera"],
    ["/r/K7QP2M/stats/QW5u", "/r/:code/stats/:id"],
    ["/r/K7QP2M/games", "/r/:code/games"],
    ["/r/K7QP2M/games/g_0123456789ab", "/r/:code/games/:id"],
    ["/r/K7QP2M/two-homes/remote", "/r/:code/two-homes/:role"],
    ["/r/K7QP2M/two-homes/Ann", "other"],
    ["/m/K7QP2M", "/m/:code"],
    ["/m/K7QP2M/x", "other"],
    ["/somewhere/else", "other"],
  ])("maps %s to the route pattern %s", (path, pattern) => {
    expect(routePattern(path)).toBe(pattern);
  });

  it("leaves nothing of the link to a match or the key of a board, which stand behind the #", () => {
    const text = "at https://knurl.example/m/K7QP2M#se-cret_1 (/r/K7QP2M#se-cret_2) '/r/K7QP2M/remote?x=1#se-cret_3'";
    expect(scrubPaths(text)).toBe("at https://knurl.example/m/:code (/r/:code) '/r/:code/remote'");
    expect(scrubPaths("at https://knurl.example/send-darts#se-cret_4, '/training/phone#se-cret_5.trial'")).toBe(
      "at https://knurl.example/send-darts '/training/phone'",
    );
    // That is how React names its errors.
    expect(scrubPaths("Minified React error #418")).toBe("Minified React error #418");
  });

  it("scrubs game ids, which a hand-typed path can make anything", () => {
    expect(scrubPaths("at /r/K7QP2M/games/AnnSmith and /api/rooms/K7QP2M/games/g_0123456789ab?x=1")).toBe(
      "at /r/:code/games/:id and /api/rooms/:code/games/:id",
    );
  });

  it("scrubs room codes, player ids and names out of paths in messages and stacks", () => {
    const text =
      "Failed to fetch https://knurl.example.com/api/rooms/K7QP2M/players/Ann%20B/stats?x=1 at /r/K7QP2M/stats/QW5u (index.js:1:2)\n" +
      "    at https://knurl.example.com/assets/index-abc123.js:12:345";
    const out = scrubPaths(text);
    expect(out).toBe(
      "Failed to fetch https://knurl.example.com/api/rooms/:code/players/:name/stats at /r/:code/stats/:id (index.js:1:2)\n" +
        "    at https://knurl.example.com/assets/index-abc123.js:12:345",
    );
    expect(out).not.toMatch(/K7QP2M|QW5u|Ann/);
  });

  it("caps every field and maps an unknown route to other", () => {
    const r = ClientErrorReportSchema.parse({
      message: "m".repeat(5000),
      stack: "s".repeat(50000),
      route: "/r/K7QP2M/remote",
      version: "v".repeat(500),
    });
    expect(r.message).toHaveLength(500);
    expect(r.stack).toHaveLength(2000);
    expect(r.version).toHaveLength(64);
    expect(r.route).toBe("other");
  });
});
