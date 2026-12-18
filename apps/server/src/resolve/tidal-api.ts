import type { Settings, SourceHealth } from '@badger/shared';

/**
 * Searching TIDAL's catalog through its official API (https://developer.tidal.com), with a
 * developer app's client ID and secret (the client credentials flow: no user, no playback).
 * Responses are JSON:API documents; see `tidal-api-oas.json` in tidal-music/tidal-sdk-web.
 */

const TOKEN_URL = 'https://auth.tidal.com/v1/oauth2/token';
const API_URL = 'https://openapi.tidal.com/v2';
const TIMEOUT_MS = 15_000;
/** A token is renewed this long before TIDAL says it expires. */
const TOKEN_MARGIN_MS = 60_000;
/** TIDAL looks up at most this many tracks or albums at a time. */
const MAX_IDS = 20;
/** The longest search TIDAL takes, in characters. */
const MAX_QUERY = 256;
/** Cover size to pick, in pixels: rows show artwork at up to about 160 px on 2× screens. */
const COVER_SIZE = 320;

export interface TidalTrack {
  id: string;
  title: string;
  artist: string | null;
  artworkUrl: string | null;
  durationMs: number | null;
}

export class TidalApiError extends Error {}

type TidalSettings = Pick<Settings, 'tidalClientId' | 'tidalClientSecret' | 'tidalCountry'>;

export class TidalApi {
  private token: { value: string; until: number; credentials: string } | null = null;

  constructor(
    private readonly settings: () => TidalSettings,
    private readonly fetchFn: typeof fetch = fetch,
    /** The laptop's region, used when no country is set. */
    private readonly region: string = localRegion(),
  ) {}

  /** Whether a client ID and secret are set. */
  get configured(): boolean {
    const s = this.settings();
    return s.tidalClientId !== '' && s.tidalClientSecret !== '';
  }

  /** The country whose catalog is searched. */
  get country(): string {
    return this.settings().tidalCountry || this.region;
  }

  async health(): Promise<SourceHealth> {
    const base = { id: 'tidal-search' as const, label: 'TIDAL search', incognito: 'unsupported' as const };
    if (!this.configured) {
      return { ...base, ok: false, disabled: true, detail: 'Add a TIDAL developer app’s client ID and secret in Settings to let guests search TIDAL.' };
    }
    try {
      await this.accessToken();
      return { ...base, ok: true, detail: `Guests can search TIDAL’s catalog for ${this.country}.` };
    } catch (err) {
      return { ...base, ok: false, detail: (err as Error).message };
    }
  }

  /** Songs matching the words, best first, with their artists and covers. */
  async search(query: string, limit = 12): Promise<TidalTrack[]> {
    const found = await this.get('/searchResults', {
      'filter[query]': query.slice(0, MAX_QUERY),
      countryCode: this.country,
      explicitFilter: 'INCLUDE',
      include: ['tracks'],
    });
    const tracks = parseSearchTracks(found).slice(0, Math.min(limit, MAX_IDS));
    if (tracks.length === 0) return [];

    const details = parseTrackDetails(
      await this.get('/tracks', { countryCode: this.country, 'filter[id]': tracks.map((t) => t.id), include: ['artists', 'albums'] }),
    );
    const albumIds = [...new Set(tracks.map((t) => details.get(t.id)?.albumId).filter((id): id is string => !!id))];
    const covers =
      albumIds.length > 0
        ? parseCovers(await this.get('/albums', { countryCode: this.country, 'filter[id]': albumIds.slice(0, MAX_IDS), include: ['coverArt'] }))
        : new Map<string, string>();

    return tracks.map((t) => {
      const d = details.get(t.id);
      return {
        id: t.id,
        title: t.title,
        artist: d && d.artists.length > 0 ? d.artists.join(', ') : null,
        artworkUrl: (d?.albumId && covers.get(d.albumId)) || null,
        durationMs: t.durationMs,
      };
    });
  }

  /** A track's length in TIDAL's catalog, or null if TIDAL doesn't say. */
  async durationOf(trackId: string): Promise<number | null> {
    const doc = asDocument(await this.get('/tracks', { countryCode: this.country, 'filter[id]': [trackId] }));
    const track = list(doc.data as Resource[]).find((r) => r?.type === 'tracks' && r.id === trackId);
    return isoDurationMs(track?.attributes?.duration);
  }

  private async get(path: string, params: Record<string, string | string[]>): Promise<unknown> {
    const url = new URL(API_URL + path);
    for (const [key, value] of Object.entries(params)) {
      for (const v of Array.isArray(value) ? value : [value]) url.searchParams.append(key, v);
    }
    for (let attempt = 0; ; attempt++) {
      const res = await this.request(url, {
        headers: { authorization: `Bearer ${await this.accessToken()}`, accept: 'application/vnd.api+json' },
      });
      // A token TIDAL no longer accepts: get a new one, once.
      if (res.status === 401 && attempt === 0) {
        this.token = null;
        continue;
      }
      if (!res.ok) throw new TidalApiError(`TIDAL answered ${res.status}${await errorDetail(res)}.`);
      return res.json();
    }
  }

  private async accessToken(): Promise<string> {
    const s = this.settings();
    if (!this.configured) throw new TidalApiError('TIDAL search isn’t set up.');
    const credentials = `${s.tidalClientId}:${s.tidalClientSecret}`;
    if (this.token && this.token.credentials === credentials && Date.now() < this.token.until) return this.token.value;
    const res = await this.request(new URL(TOKEN_URL), {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(credentials).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ grant_type: 'client_credentials' }).toString(),
    });
    if (res.status === 400 || res.status === 401) throw new TidalApiError('TIDAL refused the client ID and secret. Check them in Settings.');
    if (!res.ok) throw new TidalApiError(`TIDAL’s sign-in answered ${res.status}.`);
    const body = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== 'string') throw new TidalApiError('TIDAL’s sign-in gave no token.');
    const expiresMs = (typeof body.expires_in === 'number' ? body.expires_in : 3600) * 1000;
    this.token = { value: body.access_token, until: Date.now() + Math.max(0, expiresMs - TOKEN_MARGIN_MS), credentials };
    return body.access_token;
  }

  private async request(url: URL, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchFn(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      throw new TidalApiError(`Couldn’t reach TIDAL: ${(err as Error).message}`);
    }
  }
}

// ---------- JSON:API parsing ----------

interface Resource {
  id: string;
  type: string;
  attributes?: Record<string, unknown>;
  relationships?: Record<string, { data?: { id: string; type: string }[] | { id: string; type: string } | null }>;
}

interface Document {
  data?: Resource | Resource[] | { id: string; type: string }[];
  included?: Resource[];
}

const asDocument = (doc: unknown): Document => (doc && typeof doc === 'object' ? (doc as Document) : {});
const list = <T>(v: T | T[] | null | undefined): T[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/** All resources in a document, primary and included, by `type:id`. */
function resources(doc: Document): Map<string, Resource> {
  const all = new Map<string, Resource>();
  for (const r of [...list(doc.data as Resource[]), ...(doc.included ?? [])]) {
    if (r && typeof r.id === 'string' && typeof r.type === 'string' && r.attributes) all.set(`${r.type}:${r.id}`, r);
  }
  return all;
}

const related = (r: Resource | undefined, name: string) => list(r?.relationships?.[name]?.data);

/**
 * The tracks of a search, in its order: title (with its version), duration. The answer holds one
 * `searchResults` resource, whose `tracks` relationship lists the ids in order; the tracks
 * themselves are in `included`, in no particular order.
 */
export function parseSearchTracks(raw: unknown): { id: string; title: string; durationMs: number | null }[] {
  const doc = asDocument(raw);
  const all = resources(doc);
  const results = list(doc.data as Resource[]).find((r) => r?.type === 'searchResults');
  const out: { id: string; title: string; durationMs: number | null }[] = [];
  for (const ref of related(results, 'tracks')) {
    if (ref?.type !== 'tracks') continue;
    const attrs = all.get(`tracks:${ref.id}`)?.attributes;
    const title = str(attrs?.title);
    if (!title) continue;
    const version = str(attrs?.version);
    out.push({
      id: ref.id,
      title: version && !title.toLowerCase().includes(version.toLowerCase()) ? `${title} (${version})` : title,
      durationMs: isoDurationMs(attrs?.duration),
    });
  }
  return out;
}

/** Each track's artist names (in TIDAL's order) and album id. */
export function parseTrackDetails(raw: unknown): Map<string, { artists: string[]; albumId: string | null }> {
  const doc = asDocument(raw);
  const all = resources(doc);
  const out = new Map<string, { artists: string[]; albumId: string | null }>();
  for (const track of list(doc.data as Resource[])) {
    if (track?.type !== 'tracks') continue;
    const artists = related(track, 'artists')
      .map((a) => str(all.get(`artists:${a.id}`)?.attributes?.name))
      .filter((n): n is string => n !== null);
    out.set(track.id, { artists, albumId: related(track, 'albums')[0]?.id ?? null });
  }
  return out;
}

/** Each album's cover: the file closest to COVER_SIZE wide. */
export function parseCovers(raw: unknown): Map<string, string> {
  const doc = asDocument(raw);
  const all = resources(doc);
  const out = new Map<string, string>();
  for (const album of list(doc.data as Resource[])) {
    if (album?.type !== 'albums') continue;
    const art = related(album, 'coverArt')[0];
    const files = all.get(`artworks:${art?.id}`)?.attributes?.files;
    if (!Array.isArray(files)) continue;
    let best: { href: string; off: number } | null = null;
    for (const f of files as { href?: unknown; meta?: { width?: unknown } }[]) {
      const href = str(f?.href);
      if (!href) continue;
      const width = typeof f.meta?.width === 'number' ? f.meta.width : COVER_SIZE * 4;
      const off = Math.abs(width - COVER_SIZE);
      if (!best || off < best.off) best = { href, off };
    }
    if (best) out.set(album.id, best.href);
  }
  return out;
}

/** "PT3M22S" → 202000; anything else → null. */
export function isoDurationMs(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(v);
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return Math.round(((Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * 1000);
}

async function errorDetail(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { errors?: { detail?: unknown }[] };
    const detail = str(body.errors?.[0]?.detail);
    return detail ? `: ${detail}` : '';
  } catch {
    return '';
  }
}

/** The region of this Mac's locale, like "FI", or "US". */
function localRegion(): string {
  try {
    const region = new Intl.Locale(Intl.DateTimeFormat().resolvedOptions().locale).maximize().region;
    return region && /^[A-Z]{2}$/.test(region) ? region : 'US';
  } catch {
    return 'US';
  }
}
