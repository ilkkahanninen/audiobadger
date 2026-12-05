import { chmod, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { lastLine, run } from './proc.ts';

export interface YtInfo {
  sourceRef: string;
  webpageUrl: string;
  title: string;
  artist: string | null;
  durationMs: number | null;
  artworkUrl: string | null;
  isLive: boolean;
}

export interface YtSearchResult {
  id: string;
  url: string;
  title: string;
  channel: string | null;
  durationMs: number | null;
}

export class YtDlpError extends Error {}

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

  private baseArgs(): string[] {
    return [
      '--ignore-config',
      '--no-cookies',
      '--no-cookies-from-browser',
      '--no-warnings',
      '--no-playlist',
      '--js-runtimes',
      `node:${process.execPath}`,
    ];
  }

  async resolve(url: string): Promise<YtInfo> {
    const { stdout } = await this.exec([...this.baseArgs(), '-J', '--', url], 60_000);
    const j = JSON.parse(stdout) as Record<string, unknown>;
    if (j._type === 'playlist' || Array.isArray(j.entries)) {
      throw new YtDlpError('Playlists are not supported; share a single song.');
    }
    const str = (k: string) => (typeof j[k] === 'string' && j[k] ? (j[k] as string) : null);
    const duration = typeof j.duration === 'number' ? Math.round(j.duration * 1000) : null;
    const liveStatus = str('live_status');
    return {
      sourceRef: `${str('extractor_key') ?? 'web'}:${str('id') ?? url}`,
      webpageUrl: str('webpage_url') ?? url,
      title: str('track') ?? str('title') ?? url,
      artist: str('artist') ?? str('creator') ?? str('uploader') ?? str('channel'),
      durationMs: duration,
      artworkUrl: str('thumbnail'),
      isLive: j.is_live === true || liveStatus === 'is_live' || liveStatus === 'is_upcoming',
    };
  }

  /** Downloads the best audio stream; returns the final file path. */
  async download(url: string, outBase: string): Promise<string> {
    const { stdout } = await this.exec(
      [
        ...this.baseArgs(),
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

  async search(query: string, count = 5): Promise<YtSearchResult[]> {
    const { stdout } = await this.exec(
      [...this.baseArgs(), '-J', '--flat-playlist', '--', `ytsearch${count}:${query}`],
      60_000,
    );
    const j = JSON.parse(stdout) as { entries?: Record<string, unknown>[] };
    return (j.entries ?? []).flatMap((e) => {
      const id = typeof e.id === 'string' ? e.id : null;
      if (!id) return [];
      return [
        {
          id,
          url: `https://www.youtube.com/watch?v=${id}`,
          title: typeof e.title === 'string' ? e.title : '',
          channel: typeof e.channel === 'string' ? e.channel : typeof e.uploader === 'string' ? e.uploader : null,
          durationMs: typeof e.duration === 'number' ? Math.round(e.duration * 1000) : null,
        },
      ];
    });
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
  if (/Unsupported URL/i.test(msg)) return 'That site is not supported.';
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
