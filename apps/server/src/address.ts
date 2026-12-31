/** An IPv6 address as its eight groups (hex, no leading zeros), or null for anything else. */
function ipv6Groups(ip: string): string[] | null {
  if (!ip.includes(":")) return null;
  const bare = ip.split("%")[0]!.toLowerCase();
  const [head = "", tail] = bare.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups =
    tail === undefined
      ? left
      : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups.map((g) => parseInt(g || "0", 16).toString(16));
}

const MAPPED_V4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/**
 * The key for per-address limits. An IPv6 user usually gets a whole /64, so one person could otherwise
 * use any number of addresses: IPv6 addresses count per /64. IPv4 (also as ::ffff:a.b.c.d) counts per address.
 */
export function addressKey(ip: string): string {
  const mapped = MAPPED_V4.exec(ip);
  if (mapped) return mapped[1]!;
  const groups = ipv6Groups(ip);
  return groups ? `${groups.slice(0, 4).join(":")}::/64` : ip;
}

/** For limits that last a day: a home can have a whole /48 with IPv6, which is 65,536 of the networks of `addressKey`. */
export function homeKey(ip: string): string {
  const groups = MAPPED_V4.test(ip) ? null : ipv6Groups(ip);
  return groups ? `${groups.slice(0, 3).join(":")}::/48` : addressKey(ip);
}

/**
 * An address with its last part removed, for logs: the network an IPv4 address is in (/24), or the
 * site an IPv6 address belongs to (/48). Enough to see where load comes from, not who it is.
 */
export function truncateAddress(ip: string): string {
  const v4 = MAPPED_V4.exec(ip)?.[1] ?? (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip) ? ip : null);
  if (v4) return `${v4.split(".").slice(0, 3).join(".")}.0/24`;
  const groups = ipv6Groups(ip);
  if (!groups) return "unknown";
  // Trailing zero groups go into the "::", as IPv6 is usually written: 2001:db8::/48.
  const site = groups.slice(0, 3);
  while (site.length > 0 && site.at(-1) === "0") site.pop();
  return `${site.join(":")}::/48`;
}
