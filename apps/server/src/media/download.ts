import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export class DownloadError extends Error {}

const LOCAL_ADDRESS = 'Links to local network addresses are not allowed.';

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 96], // unspecified, loopback and IPv4-compatible addresses
  ['64:ff9b::', 96], // NAT64
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

/**
 * True for loopback, private, link-local, CGNAT and other non-public addresses. IPv4 addresses
 * written as IPv6 (`::ffff:7f00:1`) count as the IPv4 address they stand for.
 */
export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 0) return true;
  return blocked.check(ip, family === 6 ? 'ipv6' : 'ipv4');
}

export async function assertPublicHost(url: URL): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new DownloadError('Only http(s) links are supported.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (addresses.length === 0) throw new DownloadError('Could not resolve that address.');
  if (addresses.some((a) => isPrivateAddress(a.address))) throw new DownloadError(LOCAL_ADDRESS);
}

/**
 * Name lookup for downloads: the connection goes to an address that was checked, so a name can't
 * point somewhere public for assertPublicHost and then at the local network for the download.
 */
function publicLookup(
  hostname: string,
  options: LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
): void {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '');
    if (addresses.length === 0) return callback(new DownloadError('Could not resolve that address.'), '');
    if (addresses.some((a) => isPrivateAddress(a.address))) return callback(new DownloadError(LOCAL_ADDRESS), '');
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });
}

/** One GET request to a public address, without following redirects. */
function publicGet(url: URL, timeoutMs: number): Promise<IncomingMessage> {
  const get = url.protocol === 'https:' ? httpsGet : httpGet;
  return new Promise((resolve, reject) => {
    const req = get(url, { lookup: publicLookup, signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'AudioBadger' } }, resolve);
    req.on('error', reject);
  });
}

function redirectTarget(res: IncomingMessage): string | null {
  const status = res.statusCode ?? 0;
  return status >= 300 && status < 400 && res.headers.location ? res.headers.location : null;
}

/** GET that re-checks every redirect hop against the private-address guard. */
async function safeGet(input: string, timeoutMs: number, maxRedirects = 5): Promise<IncomingMessage> {
  let url = new URL(input);
  for (let i = 0; i <= maxRedirects; i++) {
    await assertPublicHost(url);
    const res = await publicGet(url, timeoutMs);
    const location = redirectTarget(res);
    if (!location) return res;
    res.resume();
    url = new URL(location, url);
  }
  throw new DownloadError('Too many redirects.');
}

/** Follows redirects of a short link (spotify.link, tidal.link) and returns the final URL. */
export async function resolveRedirects(input: string): Promise<string> {
  let url = new URL(input);
  for (let i = 0; i < 5; i++) {
    await assertPublicHost(url);
    const res = await publicGet(url, 15_000);
    const location = redirectTarget(res);
    res.destroy();
    if (!location) break;
    url = new URL(location, url);
  }
  return url.href;
}

/** Downloads an audio file with a size limit. Rejects non-audio content types. */
export async function downloadAudioFile(url: string, dest: string, maxBytes: number): Promise<{ contentType: string }> {
  const res = await safeGet(url, 30_000);
  const status = res.statusCode ?? 0;
  if (status < 200 || status >= 300) {
    res.destroy();
    throw new DownloadError(`Download failed (HTTP ${status}).`);
  }
  const contentType = (res.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (contentType && !contentType.startsWith('audio/') && contentType !== 'application/octet-stream' && contentType !== 'video/ogg' && contentType !== 'video/webm') {
    res.destroy();
    throw new DownloadError(`That link is not an audio file (${contentType}).`);
  }
  const declared = Number(res.headers['content-length'] ?? 0);
  if (declared > maxBytes) {
    res.destroy();
    throw new DownloadError(`File is too large (max ${Math.round(maxBytes / 1e6)} MB).`);
  }
  let received = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      received += chunk.length;
      if (received > maxBytes) cb(new DownloadError(`File is too large (max ${Math.round(maxBytes / 1e6)} MB).`));
      else cb(null, chunk);
    },
  });
  try {
    await pipeline(res, limiter, createWriteStream(dest));
  } catch (err) {
    await rm(dest, { force: true });
    throw err instanceof DownloadError ? err : new DownloadError(`Download failed: ${(err as Error).message}`);
  }
  return { contentType };
}

/** Fetches a public HTML page (for og: metadata), optionally with a crawler user agent. */
export async function fetchPage(url: string, userAgent?: string): Promise<string> {
  const res = await fetch(url, {
    headers: userAgent ? { 'user-agent': userAgent } : {},
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new DownloadError(`HTTP ${res.status}`);
  return res.text();
}
