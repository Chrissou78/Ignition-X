// The key a per-client rate limit is counted under, from the proxy's X-Forwarded-For header.
//
// IPv4 is the full address. IPv6 is the /64 (the first four hextets): one subscriber is normally handed a whole /64
// (often much more), so keying on the full address would let a single client mint a new "IP" on every request.
import type { NextRequest } from "next/server";

/** Expands an IPv6 address to its eight hextets, or null when it is not valid IPv6. */
function ipv6Hextets(ip: string): number[] | null {
  let s = ip.split("%")[0]; // a zone id such as fe80::1%eth0
  // A trailing dotted IPv4 part (::ffff:1.2.3.4) is two hextets.
  const v4 = s.match(/^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const o = v4.slice(2).map(Number);
    if (o.some((n) => n > 255)) return null;
    s = `${v4[1]}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part === "" ? [] : part.split(":"));
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const all = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  const out = all.map((h) => (/^[0-9a-fA-F]{1,4}$/.test(h) ? parseInt(h, 16) : NaN));
  return out.length === 8 && out.every((n) => !Number.isNaN(n)) ? out : null;
}

/** The rate-limit key for a client address: the address itself for IPv4, `<first four hextets>::/64` for IPv6. */
export function rateLimitKeyForIp(raw: string): string {
  const ip = raw.trim();
  if (!ip) return "unknown";
  if (!ip.includes(":")) return ip;
  const h = ipv6Hextets(ip);
  if (!h) return ip;
  // IPv4-mapped (::ffff:a.b.c.d) is an IPv4 client.
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) {
    return `${h[6] >> 8}.${h[6] & 255}.${h[7] >> 8}.${h[7] & 255}`;
  }
  return `${h.slice(0, 4).map((x) => x.toString(16)).join(":")}::/64`;
}

export function clientRateLimitKey(req: NextRequest): string {
  return rateLimitKeyForIp((req.headers.get("x-forwarded-for") ?? "").split(",")[0]);
}

/** True when a declared Content-Length is already above the limit, so the body need not be read at all. */
export function declaredBodyTooLarge(req: NextRequest, maxBytes: number): boolean {
  const declared = Number(req.headers.get("content-length"));
  return Number.isFinite(declared) && declared > maxBytes;
}
