import { fetchPage } from '../media/download.ts';

export interface TrackMetadata {
  title: string;
  artist: string | null;
  artworkUrl: string | null;
  durationMs: number | null;
}

// Spotify serves full og: tags only to link-preview crawlers.
const CRAWLER_UA = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (m, e: string) => {
    if (e.startsWith('#x')) return String.fromCodePoint(parseInt(e.slice(2), 16));
    if (e.startsWith('#') && e !== '#39') return String.fromCodePoint(parseInt(e.slice(1), 10));
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function metaTag(html: string, key: string): string | null {
  const re = new RegExp(`<meta[^>]+(?:property|name)="${key.replace(/[.:]/g, '\\$&')}"[^>]*content="([^"]*)"`, 'i');
  const reversed = new RegExp(`<meta[^>]+content="([^"]*)"[^>]*(?:property|name)="${key.replace(/[.:]/g, '\\$&')}"`, 'i');
  const m = html.match(re) ?? html.match(reversed);
  return m ? decodeEntities(m[1]!) : null;
}

function titleTag(html: string): string | null {
  const m = html.match(/<title>([^<]*)<\/title>/i);
  return m ? decodeEntities(m[1]!).trim() : null;
}

export function parseSpotifyPage(html: string): TrackMetadata | null {
  const title = metaTag(html, 'og:title');
  if (!title) return null;
  // og:description: "Rick Astley · Whenever You Need Somebody · Song · 1987"
  const artist = metaTag(html, 'og:description')?.split(' · ')[0]?.trim() || null;
  const duration = Number(metaTag(html, 'music:duration'));
  return {
    title,
    artist,
    artworkUrl: metaTag(html, 'og:image'),
    durationMs: Number.isFinite(duration) && duration > 0 ? duration * 1000 : null,
  };
}

export function parseTidalPage(html: string): TrackMetadata | null {
  // <title>ON &amp; ON 2009 by Jesse Saunders on TIDAL</title>
  const t = titleTag(html)?.match(/^(.*) by (.*) on TIDAL$/);
  let title = t?.[1] ?? null;
  let artist = t?.[2] ?? null;
  if (!title) {
    // og:title: "Jesse Saunders - ON & ON 2009"
    const og = metaTag(html, 'og:title')?.match(/^(.*?) - (.*)$/);
    artist = og?.[1] ?? null;
    title = og?.[2] ?? null;
  }
  if (!title) return null;
  return { title, artist, artworkUrl: metaTag(html, 'og:image'), durationMs: null };
}

export async function spotifyMetadata(trackId: string): Promise<TrackMetadata | null> {
  const html = await fetchPage(`https://open.spotify.com/track/${trackId}`, CRAWLER_UA).catch(() => null);
  return html ? parseSpotifyPage(html) : null;
}

export async function tidalMetadata(trackId: string): Promise<TrackMetadata | null> {
  const html = await fetchPage(`https://tidal.com/browse/track/${trackId}`, CRAWLER_UA).catch(() => null);
  return html ? parseTidalPage(html) : null;
}
