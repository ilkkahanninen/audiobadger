import { chmod, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Collection, CollectionTrack } from '../resolve/collections.ts';
import { decodeLinkPart } from './metadata.ts';
import { lastLine, run } from './proc.ts';

export interface YtInfo {
  sourceRef: string;
  webpageUrl: string;
  title: string;
  artist: string | null;
  durationMs: number | null;
  artworkUrl: string | null;
  isLive: boolean;
  /** SoundCloud has only a 30-second preview of it: the full song is for its subscribers. */
  previewOnly: boolean;
}

export interface YtSearchResult {
  id: string;
  url: string;
  title: string;
  channel: string | null;
  durationMs: number | null;
  artworkUrl: string | null;
}

/** Sites yt-dlp can search. */
export type SearchSite = 'youtube' | 'soundcloud';
const SEARCH_PREFIX: Record<SearchSite, string> = { youtube: 'ytsearch', soundcloud: 'scsearch' };
/** SoundCloud's previews are left out of its results, so it's asked for this many times more. */
const SOUNDCLOUD_EXTRA = 2;

export class YtDlpError extends Error {}

/**
 * Which pages yt-dlp may open: 'any' lets its generic extractor look for audio on any page;
 * 'known' only uses the extractors for sites it knows (see supportedSite in @badger/shared).
 */
export type Sites = 'any' | 'known';

/** At most this many songs of a playlist are listed. */
const PLAYLIST_LIMIT = 200;

const RELEASE_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos';

/**
 * Wrapper around the yt-dlp CLI. Uses a managed copy in the data dir if present,
 * otherwise whatever `yt-dlp` is on PATH (e.g. Homebrew).
 * Always runs without cookies or user config, so nothing is tied to anyone's account.
 */
export class YtDlp {
  private readonly managedPath: string;

  constructor(binDir: string) {
    this.managedPath = join(binDir, 'yt-dlp');
  }

  async locate(): Promise<{ path: string; managed: boolean } | null> {
    if (await exists(this.managedPath)) return { path: this.managedPath, managed: true };
    try {
      const { stdout } = await run('/usr/bin/which', ['yt-dlp']);
      const path = stdout.trim();
      return path ? { path, managed: false } : null;
    } catch {
      return null;
    }
  }

  async version(): Promise<string | null> {
    const loc = await this.locate();
    if (!loc) return null;
    try {
      return (await run(loc.path, ['--version'], { timeoutMs: 30_000 })).stdout.trim();
    } catch {
      return null;
    }
  }

  /** Downloads the standalone macOS build into the data dir. */
  async install(): Promise<void> {
    const res = await fetch(RELEASE_URL);
    if (!res.ok) throw new YtDlpError(`Download failed: HTTP ${res.status}`);
    const tmp = `${this.managedPath}.download`;
    await writeFile(tmp, Buffer.from(await res.arrayBuffer()));
    await chmod(tmp, 0o755);
    await rename(tmp, this.managedPath);
  }

  /** Updates yt-dlp: self-update for the managed copy, `brew upgrade` for Homebrew. */
  async update(): Promise<string> {
    const loc = await this.locate();
    if (!loc) {
      await this.install();
      return 'Installed yt-dlp.';
    }
    if (loc.managed) {
      const { stdout } = await run(loc.path, ['-U'], { timeoutMs: 120_000 });
      return lastLine(stdout);
    }
    if (loc.path.startsWith('/opt/homebrew') || loc.path.startsWith('/usr/local')) {
      const { stdout } = await run('brew', ['upgrade', 'yt-dlp'], { timeoutMs: 300_000 }).catch((e) => {
        // `brew upgrade` exits non-zero when already up to date on some versions.
        return { stdout: String(e.result?.stderr ?? e.message) };
      });
      return lastLine(stdout) || 'yt-dlp is up to date.';
    }
    throw new YtDlpError(`Cannot update yt-dlp at ${loc.path}; update it manually.`);
  }

  private async bin(): Promise<string> {
    const loc = await this.locate();
    if (!loc) throw new YtDlpError('yt-dlp is not installed.');
    return loc.path;
  }

  private baseArgs(sites: Sites = 'any'): string[] {
    return [
      '--ignore-config',
      '--no-cookies',
      '--no-cookies-from-browser',
      '--no-warnings',
      '--no-playlist',
      '--js-runtimes',
      `node:${process.execPath}`,
      // Without its generic extractor, yt-dlp opens no page that isn't on a site it knows.
      ...(sites === 'known' ? ['--ies', 'default,-generic'] : []),
    ];
  }

  /**
   * A song, or the songs of a playlist or album (listed, not resolved one by one). A video link
   * that also names a playlist (`watch?v=…&list=…`) is just that video.
   */
  async resolve(url: string, sites: Sites = 'any'): Promise<YtInfo | { playlist: Collection }> {
    const { stdout } = await this.exec(
      [...this.baseArgs(sites), '--flat-playlist', '--playlist-items', `1:${PLAYLIST_LIMIT}`, '-J', '--', url],
      60_000,
    );
    const j = JSON.parse(stdout) as Record<string, unknown>;
    if (j._type === 'playlist' || Array.isArray(j.entries)) return { playlist: playlistFromJson(j) };
    return infoFromJson(j, url);
  }

  /** Downloads the best audio stream; returns the final file path. */
  async download(url: string, outBase: string, sites: Sites = 'any'): Promise<string> {
    const { stdout } = await this.exec(
      [
        ...this.baseArgs(sites),
        '-f',
        'bestaudio/best',
        '--no-progress',
        '--no-mtime',
        '-o',
        `${outBase}.%(ext)s`,
        '--print',
        'after_move:filepath',
        '--',
        url,
      ],
      10 * 60_000,
    );
    const path = lastLine(stdout);
    if (!path || !(await exists(path))) throw new YtDlpError('Download produced no file.');
    return path;
  }

  async search(query: string, count = 5, site: SearchSite = 'youtube'): Promise<YtSearchResult[]> {
    const asked = site === 'soundcloud' ? count * SOUNDCLOUD_EXTRA : count;
    const { stdout } = await this.exec(
      [...this.baseArgs(), '-J', '--flat-playlist', '--', `${SEARCH_PREFIX[site]}${asked}:${query}`],
      60_000,
    );
    const j = JSON.parse(stdout) as Record<string, unknown>;
    return (site === 'soundcloud' ? soundcloudResultsFromJson(j) : searchResultsFromJson(j)).slice(0, count);
  }

  private async exec(args: string[], timeoutMs: number) {
    const bin = await this.bin();
    try {
      return await run(bin, args, { timeoutMs });
    } catch (err) {
      const stderr = (err as { result?: { stderr?: string } }).result?.stderr ?? '';
      const msg = lastLine(stderr).replace(/^ERROR:\s*/, '') || (err as Error).message;
      throw new YtDlpError(friendlyError(msg));
    }
  }
}

function friendlyError(msg: string): string {
  if (/Unsupported URL|No suitable extractor/i.test(msg)) return 'That site is not supported.';
  if (/Private video|Sign in to confirm your age|age.restricted/i.test(msg)) return 'That video needs a login to play.';
  if (/not available in your country|geo.?restrict/i.test(msg)) return 'That song is not available in this country.';
  if (/Video unavailable|404/i.test(msg)) return 'That song is unavailable.';
  return msg.length > 200 ? `${msg.slice(0, 200)}…` : msg;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** A playlist from `yt-dlp --flat-playlist -J`: YouTube playlists, SoundCloud sets, Bandcamp albums… */
export function playlistFromJson(j: Record<string, unknown>): Collection {
  const str = (o: Record<string, unknown>, k: string) => (typeof o[k] === 'string' && o[k] ? (o[k] as string) : null);
  const entries = (Array.isArray(j.entries) ? j.entries : []) as Record<string, unknown>[];
  const tracks = entries.flatMap((e): CollectionTrack[] => {
    const link = str(e, 'url') ?? str(e, 'webpage_url');
    if (!link || !/^https?:\/\//.test(link)) return [];
    const title = str(e, 'track') ?? str(e, 'title') ?? titleFromUrl(link);
    if (!title || /^\[(private|deleted) video\]$/i.test(title)) return [];
    const duration = typeof e.duration === 'number' && e.duration > 0 ? Math.round(e.duration * 1000) : null;
    return [{ link, title, artist: str(e, 'artist') ?? str(e, 'channel') ?? str(e, 'uploader'), durationMs: duration }];
  });
  const thumbnails = Array.isArray(j.thumbnails) ? (j.thumbnails as Record<string, unknown>[]) : [];
  const count = typeof j.playlist_count === 'number' ? j.playlist_count : null;
  return {
    kind: /album/i.test(str(j, 'extractor_key') ?? '') ? 'album' : 'playlist',
    title: str(j, 'title') ?? 'Playlist',
    by: str(j, 'artist') ?? str(j, 'uploader') ?? str(j, 'channel'),
    artworkUrl: str(j, 'thumbnail') ?? (thumbnails.length > 0 ? str(thumbnails[thumbnails.length - 1]!, 'url') : null),
    tracks,
    truncated: entries.length >= PLAYLIST_LIMIT || (count !== null && count > entries.length),
  };
}

/** Some sites list songs without titles; the link's last part reads well enough ("city-ports" → "City ports"). */
function titleFromUrl(link: string): string | null {
  const last = new URL(link).pathname.split('/').filter(Boolean).pop();
  if (!last) return null;
  const words = decodeLinkPart(last).replace(/[-_]+/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : null;
}

/** YouTube search results from `yt-dlp -J --flat-playlist ytsearchN:…`. Live streams can't be queued, so they're left out. */
export function searchResultsFromJson(j: Record<string, unknown>): YtSearchResult[] {
  const entries = (Array.isArray(j.entries) ? j.entries : []) as Record<string, unknown>[];
  return entries.flatMap((e) => {
    const id = typeof e.id === 'string' ? e.id : null;
    if (!id || e.live_status === 'is_live' || e.live_status === 'is_upcoming') return [];
    return [
      {
        id,
        url: `https://www.youtube.com/watch?v=${id}`,
        title: typeof e.title === 'string' ? e.title : '',
        channel: typeof e.channel === 'string' ? e.channel : typeof e.uploader === 'string' ? e.uploader : null,
        durationMs: typeof e.duration === 'number' ? Math.round(e.duration * 1000) : null,
        // The medium thumbnail has no black bars, so it crops well into a square.
        artworkUrl: /^[\w-]{11}$/.test(id) ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : null,
      },
    ];
  });
}

/**
 * SoundCloud search results from `yt-dlp -J --flat-playlist scsearchN:…`. Songs only its
 * subscribers can play in full are left out: they're listed with the preview's length, exactly
 * 30 s, while real uploads' lengths have milliseconds.
 */
export function soundcloudResultsFromJson(j: Record<string, unknown>): YtSearchResult[] {
  const entries = (Array.isArray(j.entries) ? j.entries : []) as Record<string, unknown>[];
  return entries.flatMap((e) => {
    const id = typeof e.id === 'string' ? e.id : typeof e.id === 'number' ? String(e.id) : null;
    const url = typeof e.webpage_url === 'string' ? e.webpage_url : null;
    if (!id || !url || e.duration === 30) return [];
    return [
      {
        id,
        url,
        title: typeof e.title === 'string' ? e.title : '',
        channel: typeof e.uploader === 'string' ? e.uploader : null,
        durationMs: typeof e.duration === 'number' ? Math.round(e.duration * 1000) : null,
        artworkUrl: soundcloudArtwork(e.thumbnails),
      },
    ];
  });
}

/** The 300 px cover, or else the largest with a known size. */
function soundcloudArtwork(thumbnails: unknown): string | null {
  const all = (Array.isArray(thumbnails) ? thumbnails : []) as { id?: unknown; url?: unknown; width?: unknown }[];
  const usable = all.filter((t) => typeof t.url === 'string');
  const medium = usable.find((t) => t.id === 't300x300');
  if (medium) return medium.url as string;
  const sized = usable.filter((t) => typeof t.width === 'number').sort((a, b) => (b.width as number) - (a.width as number));
  return (sized[0]?.url as string | undefined) ?? null;
}

/** A song from `yt-dlp -J <link>`. */
export function infoFromJson(j: Record<string, unknown>, url: string): YtInfo {
  const str = (k: string) => (typeof j[k] === 'string' && j[k] ? (j[k] as string) : null);
  const duration = typeof j.duration === 'number' ? Math.round(j.duration * 1000) : null;
  const liveStatus = str('live_status');
  const formats = (Array.isArray(j.formats) ? j.formats : []) as { format_id?: unknown }[];
  return {
    sourceRef: `${str('extractor_key') ?? 'web'}:${str('id') ?? url}`,
    webpageUrl: str('webpage_url') ?? url,
    title: str('track') ?? str('title') ?? url,
    artist: str('artist') ?? str('creator') ?? str('uploader') ?? str('channel'),
    durationMs: duration,
    artworkUrl: str('thumbnail'),
    isLive: j.is_live === true || liveStatus === 'is_live' || liveStatus === 'is_upcoming',
    // SoundCloud names its 30-second streams "…_preview".
    previewOnly: formats.length > 0 && formats.every((f) => typeof f.format_id === 'string' && f.format_id.includes('preview')),
  };
}
