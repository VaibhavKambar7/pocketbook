import net from "node:net";

/**
 * IP address and hostname classification used to keep outbound fetches on the
 * public internet. Allowlist-style for IPv6: only global unicast (2000::/3)
 * minus special-purpose blocks is considered public.
 */

function parseIpv4(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    if (p.length > 1 && p.startsWith("0")) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

function parseIpv6(input: string): number[] | null {
  let ip = input.toLowerCase();
  const zone = ip.indexOf("%");
  if (zone >= 0) ip = ip.slice(0, zone);
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);
  if (ip.length === 0) return null;

  if (ip.includes(".")) {
    const lastColon = ip.lastIndexOf(":");
    if (lastColon < 0) return null;
    const v4 = parseIpv4(ip.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const parse = (s: string): number[] | null => {
    if (s === "") return [];
    const out: number[] = [];
    for (const h of s.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(h)) return null;
      out.push(parseInt(h, 16));
    }
    return out;
  };
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  if (!head || !tail) return null;

  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    return [...head, ...new Array<number>(missing).fill(0), ...tail];
  }
  if (head.length !== 8) return null;
  return head;
}

const V4_BLOCKED: Array<[number, number]> = [
  [0x00000000, 8], // 0.0.0.0/8 "this network"
  [0x0a000000, 8], // 10.0.0.0/8 private
  [0x64400000, 10], // 100.64.0.0/10 CGNAT
  [0x7f000000, 8], // 127.0.0.0/8 loopback
  [0xa9fe0000, 16], // 169.254.0.0/16 link-local (incl. cloud metadata 169.254.169.254)
  [0xac100000, 12], // 172.16.0.0/12 private
  [0xc0000000, 24], // 192.0.0.0/24 IETF protocol assignments
  [0xc0000200, 24], // 192.0.2.0/24 TEST-NET-1
  [0xc0586300, 24], // 192.88.99.0/24 6to4 relay anycast
  [0xc0a80000, 16], // 192.168.0.0/16 private
  [0xc6120000, 15], // 198.18.0.0/15 benchmarking
  [0xc6336400, 24], // 198.51.100.0/24 TEST-NET-2
  [0xcb007100, 24], // 203.0.113.0/24 TEST-NET-3
  [0xe0000000, 4], // 224.0.0.0/4 multicast
  [0xf0000000, 4], // 240.0.0.0/4 reserved + broadcast
];

function isPublicIpv4(ip: string): boolean | null {
  const octets = parseIpv4(ip);
  if (!octets) return null;
  const value = ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
  for (const [network, prefix] of V4_BLOCKED) {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    if (((value & mask) >>> 0) === ((network & mask) >>> 0)) return false;
  }
  return true;
}

function isPublicIpv6(ip: string): boolean | null {
  const h = parseIpv6(ip);
  if (!h) return null;
  // Only global unicast 2000::/3 is allowed.
  if ((h[0] & 0xe000) !== 0x2000) return false;
  // 2001::/23 special-purpose subset used by tunnels/protocols.
  if (h[0] === 0x2001 && h[1] < 0x0200) {
    // 2001::/32 Teredo, 2001:2::/48 benchmarking, 2001:10::/28 + 2001:20::/28 ORCHID,
    // 2001:db8::/32 documentation (below), 2001:1::1/128 + 2001:1::2/128 special.
    if (h[1] === 0x0000 || h[1] === 0x0002 || (h[1] & 0xfff0) === 0x0010 || (h[1] & 0xfff0) === 0x0020) {
      return false;
    }
    if (h[1] === 0x0001) return false;
  }
  // 2001:db8::/32 documentation
  if (h[0] === 0x2001 && h[1] === 0x0db8) return false;
  // 2002::/16 6to4 (embeds an IPv4 address)
  if (h[0] === 0x2002) return false;
  // 3fff::/20 documentation (RFC 9637)
  if ((h[0] & 0xfff0) === 0x3ff0) return false;
  return true;
}

/**
 * Returns true when the IP string is a public, globally routable unicast address.
 * Anything loopback, private, link-local, multicast, reserved or unparseable is rejected.
 */
export function isPublicIp(ip: string): boolean {
  const bare = ip.startsWith("[") && ip.endsWith("]") ? ip.slice(1, -1) : ip;
  const family = net.isIP(bare);
  if (family === 4) return isPublicIpv4(bare) === true;
  if (family === 6) return isPublicIpv6(bare) === true;
  return false;
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal",
  "kubernetes",
  "kubernetes.default",
  "kubernetes.default.svc",
]);

const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".home.arpa",
  ".lan",
  ".intranet",
  ".corp",
  ".localnet",
];

/**
 * Hostname-level blocklist (no DNS involved). IP literals are checked with isPublicIp.
 * Single-label hostnames (no dot) are rejected because they only resolve on private networks.
 */
export function isBlockedHostname(hostname: string): boolean {
  let host = hostname.trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (!host || host.length > 253) return true;
  const family = net.isIP(host);
  if (family !== 0) return !isPublicIp(host);
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  for (const suffix of BLOCKED_SUFFIXES) {
    if (host.endsWith(suffix)) return true;
  }
  if (!host.includes(".")) return true;
  return false;
}
