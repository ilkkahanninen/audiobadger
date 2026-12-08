import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';

/**
 * The guest's address. Behind the hosting platform's proxy the connection comes from the proxy,
 * which adds the guest's address to the end of X-Forwarded-For; `trustProxyHops` says how many
 * proxies add an entry there. Entries further left are whatever the guest sent, so they're not
 * trusted.
 */
export function clientIp(req: IncomingMessage, trustProxyHops: number): string {
  const direct = normalizeIp(req.socket.remoteAddress ?? '');
  if (trustProxyHops <= 0) return direct;
  const header = req.headers['x-forwarded-for'];
  const hops = (Array.isArray(header) ? header.join(',') : (header ?? ''))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const entry = hops[Math.max(0, hops.length - trustProxyHops)];
  const ip = entry ? normalizeIp(entry) : '';
  return isIP(ip) ? ip : direct;
}

/** IPv4 addresses written as IPv6 (`::ffff:1.2.3.4`) become plain IPv4. */
export function normalizeIp(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  return mapped ? mapped[1]! : ip;
}

/**
 * Whose tries count together: an IPv4 address, or an IPv6 /64, since one home or phone gets a
 * whole /64 and could change its address within it at will.
 */
export function ipKey(ip: string): string {
  if (isIP(ip) !== 6) return ip;
  const groups = expandIpv6(ip);
  return groups ? `${groups.slice(0, 4).join(':')}::/64` : ip;
}

/** The eight groups of an IPv6 address, without leading zeros. */
function expandIpv6(ip: string): string[] | null {
  const address = ip.split('%')[0]!.toLowerCase();
  const [head, tail] = address.includes('::') ? address.split('::') : [address, undefined];
  const parts = (s: string | undefined) => (s ? s.split(':') : []);
  const groups = (list: string[]) => list.reduce((n, p) => n + (p.includes('.') ? 2 : 1), 0);
  const h = parts(head);
  const t = parts(tail);
  const missing = 8 - groups(h) - groups(t);
  if (tail === undefined ? missing !== 0 : missing < 0) return null;
  // An IPv4 address at the end only matters past the first four groups, so it's kept as it is.
  return [...h, ...Array<string>(tail === undefined ? 0 : missing).fill('0'), ...t].map((g) =>
    g.includes('.') ? g : parseInt(g, 16).toString(16),
  );
}
