import { SUPPORTED_SITES } from './supported-sites.ts';

/** Each listed domain's name ('' when it has none); null for hosts that are refused. */
let table: Map<string, string | null> | null = null;

function sites(): Map<string, string | null> {
  if (table) return table;
  table = new Map();
  for (const line of SUPPORTED_SITES.split('\n')) {
    const [name = '', domains = ''] = line.split('|');
    for (const domain of domains.split(' ')) if (domain) table.set(domain, name === '!' ? null : name);
  }
  return table;
}

/**
 * The name of the site a link is on ("Mixcloud", or its domain when it has no name), if yt-dlp has
 * its own extractor for that site; otherwise null. Without one, yt-dlp would treat the link as any
 * web page, which a guest over the Internet mustn't make the laptop open.
 */
export function supportedSite(link: string | URL): string | null {
  let url: URL;
  try {
    url = typeof link === 'string' ? new URL(link) : link;
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  // The domain itself, then each parent domain: "www.mixcloud.com", "mixcloud.com", "com".
  let host = url.hostname.toLowerCase().replace(/\.$/, '');
  for (;;) {
    const name = sites().get(host);
    if (name !== undefined) return name === null ? null : name || host;
    const dot = host.indexOf('.');
    if (dot < 0) return null;
    host = host.slice(dot + 1);
  }
}
