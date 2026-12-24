import { describe, expect, it } from "vitest";
import { parseClientMessage, parseServerMessage } from "./codec";
import { homeOnly, MAX_LINES, MAX_SDP } from "./video";

const line = (address: string, rest = "") => `a=candidate:1 1 udp 2122 ${address} 5000 typ host${rest}`;
const NAME = "1f47aa00-12ab-4cde-8f00-0123456789ab.local";
const HOME = ["192.168.1.20", "10.0.0.4", "172.16.0.9", "172.31.255.1", "169.254.3.3", "fd12:3456::7", NAME];

/** Only the lines about addresses. */
const kept = (...lines: string[]) =>
  homeOnly(["v=0", ...lines].join("\r\n"))
    .split("\r\n")
    .slice(1, -1);

describe("the addresses in an offer or an answer", () => {
  it("keeps those that only work inside a home, without what stands behind them", () => {
    expect(kept(...HOME.map((a) => line(a, " generation 0 ufrag Ab1 network-cost 999")))).toEqual(
      HOME.map((a) => line(a)),
    );
    expect(kept("a=end-of-candidates")).toEqual(["a=end-of-candidates"]);
  });

  it.each([
    ...["172.32.0.1", "172.15.0.1", "100.101.4.5", "84.22.1.9", "192.169.1.1", "10.0.0.256", "0.0.0.0", "127.0.0.1"],
    ...["2001:db8::1", "fe80::1", "::1", "::ffff:84.22.1.9", "10.0.0.4.example.com", "nas.local", "example.com", ""],
  ])("leaves out %s", (address) => {
    expect(kept(line(address))).toEqual([]);
  });

  it("leaves out everything that isn't a plain address of the device itself", () => {
    const home = line("192.168.1.20");
    const tricks = [
      home.replace("udp", "tcp"),
      home.replace("typ host", "typ srflx raddr 84.22.1.9 rport 1"),
      home.replace("typ host", "typ relay"),
      ` ${home}`,
      home.toUpperCase(),
      home.replace("a=candidate:", "a=remote-candidates:"),
      home.replace(" 5000 ", " 5000000 "),
      home.replace(" 5000 ", "  "),
      "a=candidate:",
      "a=candidate",
    ];
    for (const trick of tricks) expect(kept(trick), trick).toEqual([]);
    expect(kept(line("192.168.1.20", " raddr 84.22.1.9 rport 1"))).toEqual([home]);
    // Whichever way its lines end.
    expect(kept(`a=mid:0\n${line("84.22.1.9")}\r${line("2001:db8::1")}\n${home}`)).toEqual(["a=mid:0", home]);
    expect(kept(...Array.from({ length: 50 }, () => home))).toHaveLength(16);
  });

  it.each([
    ["o=84.22.1.9 1 1 IN IP4 127.0.0.1", "o=- 1 1 IN IP4 127.0.0.1"],
    ["o=- 1 1 IN  IP4 84.22.1.9", "o=- 1 1 IN IP4 127.0.0.1"],
    ["o=- 1 1 IN IP4 127.0.0.1 84.22.1.9", "o=- 1 1 IN IP4 127.0.0.1"],
    ["o=2001:db8::1", "o=- 0 0 IN IP4 127.0.0.1"],
    ["o=- 1 84.22.1.9", "o=- 0 0 IN IP4 127.0.0.1"],
    ["o=mozilla...THIS_IS_SDPARTA-162.0 7912 0 IN IP4 0.0.0.0", "o=- 7912 0 IN IP4 127.0.0.1"],
  ])("writes the line about who made it itself: %s", (line, own) => {
    expect(kept(line)).toEqual([own]);
  });

  it("takes them out of the other lines too, and leaves the rest as it was", () => {
    const rest = [
      "s=-",
      "t=0 0",
      "a=group:BUNDLE 0",
      "a=extmap-allow-mixed",
      "a=msid-semantic: WMS 7e2d6c8e-0a4c-4b69-9d3f-3b6b6f1f0f11",
      "m=video 50123 UDP/TLS/RTP/SAVPF 96 97",
      "a=ice-ufrag:Ab1+",
      "a=ice-pwd:4oZ1/0lVQ3aSg0Xw1yq9cW5t",
      "a=ice-options:trickle",
      `a=fingerprint:sha-256 ${Array.from({ length: 32 }, () => "AB").join(":")}`,
      "a=setup:actpass",
      "a=extmap:2 http://www.webrtc.org/experiments/rtp-hdrext/abs-send-time",
      "a=extmap:9 urn:ietf:params:rtp-hdrext:sdes:mid",
      "a=rtcp-mux",
      "a=rtcp-fb:96 nack pli",
      "a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
      "a=ssrc-group:FID 123456 654321",
      "a=ssrc:123456 cname:Q3aSg0Xw1yq9cW5t",
    ];
    expect(kept(...rest)).toEqual(rest);
    expect(
      kept(
        "o=- 4611731400430051336 2 IN IP6 2001:db8::1",
        "c=IN IP4 84.22.1.9",
        "a=rtcp:50124 IN IP4 84.22.1.9",
        "a=x-note:84.22.1.9",
        "a=x-note:2001:db8::1",
        "a=fingerprint:sha-256 2001:db8:0:1::1",
        "a=fingerprint:sha-256 2001:DB8:0:1:2:3:4:5",
        "a=fingerprint:sha-256 AB:CD",
        "u=http://84.22.1.9/",
        "e=ann@example.com",
        "just text",
      ),
    ).toEqual(["o=- 4611731400430051336 2 IN IP4 127.0.0.1", "c=IN IP4 0.0.0.0", "a=rtcp:9 IN IP4 0.0.0.0"]);
  });
});

describe("video messages", () => {
  const sdp = `v=0\r\n${line("192.168.1.20")}\r\n${line("84.22.1.9")}\r\n`;
  const clean = `v=0\r\n${line("192.168.1.20")}\r\n`;
  const signal = (data: unknown, more: object = {}) =>
    parseClientMessage(JSON.stringify({ type: "video.signal", to: "c_1", data, ...more }));

  it("come through with only what belongs in them, and only with home addresses, on both sides", () => {
    for (const kind of ["offer", "answer"]) {
      const data = { kind, call: "a1", sdp };
      expect(signal({ ...data, more: 1 }, { more: 1 })).toEqual({
        ok: true,
        value: { type: "video.signal", to: "c_1", data: { ...data, sdp: clean } },
      });
      expect(parseServerMessage(JSON.stringify({ type: "video.signal", from: "c_2", data }))).toEqual({
        ok: true,
        value: { type: "video.signal", from: "c_2", data: { ...data, sdp: clean } },
      });
    }
    for (const data of [
      { kind: "stops", call: "a1", reason: "slow" },
      { kind: "resumes", call: "a1" },
      { kind: "cant", call: "a1", reason: "no-room" },
      { kind: "shows", call: "a1", on: false },
    ])
      expect(signal(data)).toMatchObject({ ok: true, value: { data } });
  });

  it("are refused when any part is odd", () => {
    const offer = { kind: "offer", call: "a1", sdp: "v=0\r\n" };
    expect(signal(offer).ok).toBe(true);
    const odd: unknown[] = [
      ...[null, "", 1, true, [], {}, [offer], "offer"],
      ...[{ ...offer, kind: "constructor" }, { ...offer, kind: ["offer"] }, { kind: "offer" }],
      ...["", "a".repeat(17), "a b", "../", 1, null, {}].map((call) => ({ ...offer, call })),
      ...["", "x", "v=1", null, 1, {}, ["v=0"], "v=0\r\n\u0000", "v=0\r\ns=\u00e9", "\r\nv=0"].map((s) => ({
        ...offer,
        sdp: s,
      })),
      { ...offer, sdp: `v=0\r\n${"a".repeat(MAX_SDP)}` },
      { kind: "stops", call: "a1", reason: "because" },
      { kind: "cant", call: "a1", reason: "slow" },
      { kind: "shows", call: "a1", on: "yes" },
    ];
    for (const data of odd) expect(signal(data).ok, JSON.stringify(data)?.slice(0, 60)).toBe(false);
    for (const to of ["", "x".repeat(65), null, {}, 1]) expect(signal(offer, { to }).ok).toBe(false);
  });

  it("aren't longer after that than they may be", () => {
    const real = `v=0\r\n${"a=rtpmap:96 H264/90000\r\n".repeat(200)}`;
    expect(signal({ kind: "offer", call: "a1", sdp: real }).ok).toBe(true);
    for (const grows of ["c=\n", "a=rtcp:\n", "a=\n", "o=\n", '"', "\\"]) {
      const sdp = `v=0\n${grows.repeat(MAX_SDP)}`.slice(0, MAX_SDP);
      const r = signal({ kind: "offer", call: "a1", sdp });
      const size = r.ok ? JSON.stringify(r.value).length : 0;
      expect(size, JSON.stringify(grows)).toBeLessThan(18_500);
      if (r.ok && r.value.type === "video.signal" && r.value.data.kind === "offer")
        expect(r.value.data.sdp.length).toBeLessThanOrEqual(MAX_SDP);
    }
    // As many as fit in a message that the server takes.
    expect(signal({ kind: "offer", call: "a1", sdp: `v=0\n${"c=\n".repeat(3950)}` }).ok).toBe(false);
  });

  it.each(["\n", "\r", "\r\n"])("have at most a thousand lines, that end in %j", (end) => {
    const sdp = (lines: number) => ["v=0", ...Array.from({ length: lines - 1 }, () => "a=x")].join(end) + end;
    const isTaken = (lines: number) => signal({ kind: "answer", call: "a1", sdp: sdp(lines) }).ok;
    expect([isTaken(140), isTaken(MAX_LINES), isTaken(MAX_LINES + 1), isTaken(2000)]).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it("don't cost much time, whatever is in them", () => {
    const worst = ["0:", "1.", "a=candidate:", "\r", "f:"].map((s) =>
      `v=0\r\na=${s.repeat(MAX_SDP)}`.slice(0, MAX_SDP),
    );
    const at = Date.now();
    for (const s of worst) signal({ kind: "offer", call: "a1", sdp: s });
    expect(Date.now() - at).toBeLessThan(200);
  });
});
