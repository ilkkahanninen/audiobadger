import { fetchPage } from '../media/download.ts';
import { decodeEntities } from './providers.ts';

/** An album's or playlist's songs, each with a link to add it as a single song. */
export interface Collection {
  kind: 'album' | 'playlist';
  title: string;
  /** The album's artist, or who made the playlist. */
  by: string | null;
  artworkUrl: string | null;
  tracks: CollectionTrack[];
  /** The list stops at the service's limit, so there may be more songs. */
  truncated: boolean;
}

export interface CollectionTrack {
  link: string;
  title: string;
  artist: string | null;
  durationMs: number | null;
}

// The embed pages are made for browsers.
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';

/** How many songs the embed pages list at most. */
const SPOTIFY_LIMIT = 100;
const TIDAL_LIMIT = 50;

/**
 * Spotify's embeddable player page (no account or API key needed) carries the album or
 * playlist as JSON in `__NEXT_DATA__`. Only songs are kept, not podcast episodes or local files.
 */
export function parseSpotifyEmbed(html: string): Collection | null {
  const json = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/)?.[1];
  if (!json) return null;
  let entity: SpotifyEntity | undefined;
  try {
    entity = JSON.parse(json)?.props?.pageProps?.state?.data?.entity;
  } catch {
    return null;
  }
  if (!entity || (entity.type !== 'album' && entity.type !== 'playlist') || !Array.isArray(entity.trackList)) return null;
  const tracks = entity.trackList.flatMap((t): CollectionTrack[] => {
    const id = t.uri?.match(/^spotify:track:([A-Za-z0-9]{22})$/)?.[1];
    if (!id || !t.title) return [];
    return [
      {
        link: `https://open.spotify.com/track/${id}`,
        title: t.title,
        artist: t.subtitle?.trim() || null,
        durationMs: typeof t.duration === 'number' && t.duration > 0 ? t.duration : null,
      },
    ];
  });
  const images = [...(entity.visualIdentity?.image ?? [])].sort((a, b) => (b.maxWidth ?? 0) - (a.maxWidth ?? 0));
  return {
    kind: entity.type,
    title: entity.name ?? entity.title ?? 'Untitled',
    by: entity.subtitle?.trim() || null,
    artworkUrl: (images.find((i) => (i.maxWidth ?? 0) <= 640) ?? images[0])?.url ?? null,
    tracks,
    truncated: entity.trackList.length >= SPOTIFY_LIMIT,
  };
}

interface SpotifyEntity {
  type?: string;
  name?: string;
  title?: string;
  subtitle?: string;
  visualIdentity?: { image?: { url: string; maxWidth?: number }[] };
  trackList?: { uri?: string; title?: string; subtitle?: string; duration?: number }[];
}

/** TIDAL's embeddable player page is plain HTML: a header, a cover and one `<list-item>` per song. */
export function parseTidalEmbed(html: string): Collection | null {
  const heading = html.match(/<h1[^>]*class="media-album"[^>]*>([\s\S]*?)<\/h1>/);
  if (!heading) return null;
  const kind = /tidal\.com\/playlist\//.test(heading[1]!) ? 'playlist' : 'album';
  const by = text(html.match(/<span[^>]*class="media-artist"[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? '') || null;
  const items = [...html.matchAll(/<list-item[^>]*product-id="(\d+)"[^>]*product-type="track"[^>]*>([\s\S]*?)<\/list-item>/g)];
  const tracks = items.flatMap(([, id, body]): CollectionTrack[] => {
    const slot = (name: string) => body!.match(new RegExp(`slot="${name}"[^>]*>([\\s\\S]*?)</(?:span|time)>`))?.[1] ?? '';
    const title = text(slot('title'));
    if (!title) return [];
    // Several artists are links side by side; songs of an album leave the artist out, as it's the album's.
    const links = [...slot('artist').matchAll(/<a[^>]*>([\s\S]*?)<\/a>/g)].map(([, name]) => text(name!));
    const artist = (links.length > 0 ? links.join(', ') : text(slot('artist'))) || (kind === 'album' && by !== 'Various Artists' ? by : null);
    return [{ link: `https://tidal.com/browse/track/${id}`, title, artist, durationMs: clockMs(text(slot('duration'))) }];
  });
  return {
    kind,
    title: text(heading[1]!) || 'Untitled',
    by,
    artworkUrl: coverArt(html),
    tracks,
    truncated: items.length >= TIDAL_LIMIT,
  };
}

/** The cover from `<img class="cover-art" srcset=…>`: the largest size up to 640 pixels. */
function coverArt(html: string): string | null {
  const img = html.match(/<img[^>]*class="cover-art"[^>]*>/)?.[0];
  if (!img) return null;
  const sizes = [...(img.match(/srcset="([^"]*)"/)?.[1] ?? '').matchAll(/(\S+)\s+(\d+)w/g)].map(([, url, w]) => ({ url: url!, w: Number(w) }));
  const fitting = sizes.filter((s) => s.w <= 640).sort((a, b) => b.w - a.w)[0];
  return fitting?.url ?? img.match(/src="([^"]*)"/)?.[1] ?? null;
}

/** "5:40" or "1:02:03" → milliseconds. */
function clockMs(clock: string): number | null {
  if (!/^\d+(:\d{1,2}){1,2}$/.test(clock)) return null;
  return clock.split(':').reduce((total, part) => total * 60 + Number(part), 0) * 1000;
}

/** Text of an HTML fragment: tags removed, entities decoded, spaces collapsed. */
function text(fragment: string): string {
  return decodeEntities(fragment.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

export async function spotifyCollection(kind: 'album' | 'playlist', id: string): Promise<Collection | null> {
  const html = await fetchPage(`https://open.spotify.com/embed/${kind}/${id}`, BROWSER_UA).catch(() => null);
  return html ? parseSpotifyEmbed(html) : null;
}

export async function tidalCollection(kind: 'album' | 'playlist', id: string): Promise<Collection | null> {
  const html = await fetchPage(`https://embed.tidal.com/${kind}s/${id}`, BROWSER_UA).catch(() => null);
  return html ? parseTidalEmbed(html) : null;
}
