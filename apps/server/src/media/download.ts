import { lookup } from 'node:dns/promises';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { isIP } from 'node:net';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export class DownloadError extends Error {}

/** True for loopback, private, link-local, CGNAT and other non-public addresses. */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v === '::1' || v === '::') return true;
    if (v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80')) return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return mapped ? isPrivateAddress(mapped[1]!) : false;
  }
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

export async function assertPublicHost(url: URL): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new DownloadError('Only http(s) links are supported.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (addresses.length === 0) throw new DownloadError('Could not resolve that address.');
  if (addresses.some((a) => isPrivateAddress(a.address))) {
    throw new DownloadError('Links to local network addresses are not allowed.');
  }
}

/** fetch() that re-checks every redirect hop against the private-address guard. */
async function safeFetch(input: string, maxRedirects = 5): Promise<Response> {
  let url = new URL(input);
  for (let i = 0; i <= maxRedirects; i++) {
    await assertPublicHost(url);
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      url = new URL(location, url);
      continue;
    }
    return res;
  }
  throw new DownloadError('Too many redirects.');
}

/** Follows redirects of a short link (spotify.link, tidal.link) and returns the final URL. */
export async function resolveRedirects(input: string): Promise<string> {
  let url = new URL(input);
  for (let i = 0; i < 5; i++) {
    await assertPublicHost(url);
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
    const location = res.headers.get('location');
    await res.body?.cancel();
    if (res.status >= 300 && res.status < 400 && location) {
      url = new URL(location, url);
      continue;
    }
    break;
  }
  return url.href;
}

/** Downloads an audio file with a size limit. Rejects non-audio content types. */
export async function downloadAudioFile(url: string, dest: string, maxBytes: number): Promise<{ contentType: string }> {
  const res = await safeFetch(url);
  if (!res.ok || !res.body) throw new DownloadError(`Download failed (HTTP ${res.status}).`);
  const contentType = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (contentType && !contentType.startsWith('audio/') && contentType !== 'application/octet-stream' && contentType !== 'video/ogg' && contentType !== 'video/webm') {
    await res.body.cancel();
    throw new DownloadError(`That link is not an audio file (${contentType}).`);
  }
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > maxBytes) {
    await res.body.cancel();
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
    await pipeline(Readable.fromWeb(res.body as never), limiter, createWriteStream(dest));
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
