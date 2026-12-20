import { describe, expect, it } from "vitest";
import { addressKey, truncateAddress } from "./address";

describe("addressKey", () => {
  it("keeps IPv4 addresses, also when mapped into IPv6", () => {
    expect(addressKey("203.0.113.9")).toBe("203.0.113.9");
    expect(addressKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
  });

  it("groups IPv6 addresses by their /64", () => {
    expect(addressKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
    expect(addressKey("2001:0db8:0001:0002::1")).toBe("2001:db8:1:2::/64");
    expect(addressKey("2001:db8:1:2::ffff%eth0")).toBe("2001:db8:1:2::/64");
    expect(addressKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(addressKey("::1")).toBe("0:0:0:0::/64");
    expect(addressKey("2001:db8:1:3::1")).not.toBe(addressKey("2001:db8:1:2::1"));
  });

  it("truncates addresses for logs: /24 for IPv4, /48 for IPv6", () => {
    expect(truncateAddress("203.0.113.9")).toBe("203.0.113.0/24");
    expect(truncateAddress("::ffff:203.0.113.9")).toBe("203.0.113.0/24");
    expect(truncateAddress("2001:db8:abcd:12:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:abcd::/48");
    expect(truncateAddress("2001:db8::1")).toBe("2001:db8::/48");
    expect(truncateAddress("::1")).toBe("::/48");
    expect(truncateAddress("not an address")).toBe("unknown");
  });
});
