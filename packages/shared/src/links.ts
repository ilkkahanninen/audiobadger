export type ParsedLink =
  | { kind: 'spotify'; trackId: string; url: string }
  | { kind: 'tidal'; trackId: string; url: string }
  /** Short links (spotify.link, tidal.link) must be resolved by following the redirect, then parsed again. */
  | { kind: 'short'; provider: 'spotify' | 'tidal'; url: string }
  | { kind: 'direct'; url: string }
  | { kind: 'ytdlp'; url: string }
  /** An album, playlist, artist… `id` is set for albums and playlists, whose songs can be listed. */
  | { kind: 'collection'; provider: 'spotify' | 'tidal'; collection: string; id: string | null; url: string }
  | { kind: 'invalid'; reason: string };

export const AUDIO_EXTENSIONS = [
  'mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'oga', 'opus', 'aif', 'aiff', 'alac', 'wma', 'weba', 'mka',
] as const;

const SPOTIFY_HOSTS = new Set(['open.spotify.com', 'play.spotify.com']);
const SPOTIFY_SHORT_HOSTS = new Set(['spotify.link', 'spoti.fi']);
const TIDAL_HOSTS = new Set(['tidal.com', 'www.tidal.com', 'listen.tidal.com', 'desktop.tidal.com']);
const TIDAL_SHORT_HOSTS = new Set(['tidal.link']);

const SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;
const TIDAL_COLLECTION_ID: Record<string, RegExp> = { album: /^\d+$/, playlist: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i };

/** The id of a Spotify album or playlist; null for other kinds. */
function spotifyCollectionId(type: string | undefined, id: string | undefined): string | null {
  return (type === 'album' || type === 'playlist') && id && SPOTIFY_ID.test(id) ? id : null;
}

/** The id of a TIDAL album or playlist: the first matching part after the kind (there may be a name before it). */
function tidalCollectionId(parts: string[]): string | null {
  const pattern = TIDAL_COLLECTION_ID[parts[0] ?? ''];
  return pattern ? (parts.slice(1).find((p) => pattern.test(p)) ?? null) : null;
}
const URL_IN_TEXT = /(https?:\/\/[^\s<>"']+|spotify:[a-z]+:[A-Za-z0-9]+)/i;

/** Extracts the first link from pasted text (share sheets often add text around the URL). */
export function extractLink(input: string): string | null {
  const match = input.trim().match(URL_IN_TEXT);
  return match ? match[1]!.replace(/[),.;!?]+$/, '') : null;
}

export function parseLink(input: string): ParsedLink {
  const raw = extractLink(input);
  if (!raw) return { kind: 'invalid', reason: 'Paste a link to a song.' };

  if (raw.toLowerCase().startsWith('spotify:')) {
    const [, type, id] = raw.split(':');
    if (type === 'track' && id && SPOTIFY_ID.test(id)) {
      return { kind: 'spotify', trackId: id, url: `https://open.spotify.com/track/${id}` };
    }
    return { kind: 'collection', provider: 'spotify', collection: type ?? 'unknown', id: spotifyCollectionId(type, id), url: raw };
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { kind: 'invalid', reason: 'That does not look like a valid link.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { kind: 'invalid', reason: 'Only http(s) links are supported.' };
  }
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split('/').filter(Boolean);

  if (SPOTIFY_SHORT_HOSTS.has(host)) return { kind: 'short', provider: 'spotify', url: url.href };
  if (TIDAL_SHORT_HOSTS.has(host)) return { kind: 'short', provider: 'tidal', url: url.href };

  if (SPOTIFY_HOSTS.has(host)) {
    // /intl-fi/track/ID or /track/ID
    const parts = segments[0]?.startsWith('intl-') ? segments.slice(1) : segments;
    const [type, id] = parts;
    if (type === 'track' && id && SPOTIFY_ID.test(id)) {
      return { kind: 'spotify', trackId: id, url: `https://open.spotify.com/track/${id}` };
    }
    return { kind: 'collection', provider: 'spotify', collection: type ?? 'unknown', id: spotifyCollectionId(type, id), url: url.href };
  }

  if (TIDAL_HOSTS.has(host)) {
    // /browse/track/ID, /track/ID, /track/ID/u, /album/AID/track/ID
    const parts = segments[0] === 'browse' ? segments.slice(1) : segments;
    const trackIndex = parts.indexOf('track');
    const id = trackIndex >= 0 ? parts[trackIndex + 1] : undefined;
    if (id && /^\d+$/.test(id)) {
      return { kind: 'tidal', trackId: id, url: `https://tidal.com/browse/track/${id}` };
    }
    return { kind: 'collection', provider: 'tidal', collection: parts[0] ?? 'unknown', id: tidalCollectionId(parts), url: url.href };
  }

  const ext = url.pathname.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (ext && (AUDIO_EXTENSIONS as readonly string[]).includes(ext)) {
    return { kind: 'direct', url: url.href };
  }

  return { kind: 'ytdlp', url: url.href };
}

export type LinkProvider = 'spotify' | 'tidal' | 'youtube' | 'soundcloud' | 'file' | 'web';

/** Cheap client-side guess of the provider, for showing an icon while typing. */
export function guessProvider(input: string): LinkProvider | null {
  const parsed = parseLink(input);
  switch (parsed.kind) {
    case 'spotify':
    case 'tidal':
      return parsed.kind;
    case 'short':
    case 'collection':
      return parsed.provider;
    case 'direct':
      return 'file';
    case 'ytdlp': {
      const host = new URL(parsed.url).hostname;
      if (/(^|\.)(youtube\.com|youtu\.be)$/.test(host)) return 'youtube';
      if (/(^|\.)soundcloud\.com$/.test(host)) return 'soundcloud';
      return 'web';
    }
    default:
      return null;
  }
}
