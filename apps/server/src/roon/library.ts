import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, copyFile, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import type { Settings } from '@badger/shared';
import type { QueueItem } from '../db/store.ts';
import { assertPublicHost } from '../media/download.ts';
import { run, Semaphore } from '../media/proc.ts';

/** Badger Audio's folder inside Roon's watched folder. */
export const FOLDER_NAME = 'Badger Audio';
const ALBUM = 'Badger Audio';
const MAX_COVER_BYTES = 5_000_000;

export type LibraryStatus = 'off' | 'ok' | 'unreachable';

/** A song in Roon's library, by the tags Roon knows it by. */
export interface LibraryTrack {
  path: string;
  title: string;
  artist: string | null;
}

interface Format {
  ext: '.mp3' | '.m4a' | '.flac';
  muxer: string;
  audio: string[];
  /** Whether a cover picture can be embedded. */
  cover: boolean;
}

interface Logger {
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
}

/**
 * Copies uploads and downloads into Roon's watched folder, so Roon adds them to its library
 * (it notices new files within seconds) and can play them. Files get clean tags and all go on one
 * album, "Badger Audio", so they don't mix with the host's own albums. Each song is copied once
 * and stays in the library; adding the same song at a later party reuses it.
 */
export class RoonLibrary {
  private readonly copies = new Map<string, Promise<LibraryTrack>>();
  private readonly failed = new Set<string>();
  private readonly jobs = new Semaphore(1);
  private lastStatus: LibraryStatus = 'off';

  constructor(
    private readonly settings: () => Settings,
    /** Where Badger Audio keeps downloads and artwork; temporary files go here too. */
    private readonly mediaDir: string,
    private readonly log: Logger,
    private readonly ffmpeg = 'ffmpeg',
  ) {}

  /** The last checked status; `check()` refreshes it. */
  get status(): LibraryStatus {
    return this.lastStatus;
  }

  /** Roon's folder as set in Settings, or null. */
  get root(): string | null {
    return this.settings().roonFolder.trim() || null;
  }

  async check(): Promise<LibraryStatus> {
    const root = this.root;
    if (!root) return (this.lastStatus = 'off');
    try {
      await access(root, constants.W_OK);
      this.lastStatus = (await stat(root)).isDirectory() ? 'ok' : 'unreachable';
    } catch {
      this.lastStatus = 'unreachable';
    }
    return this.lastStatus;
  }

  /** Whether the song's copy failed, so it should play on this Mac instead. */
  hasFailed(item: QueueItem): boolean {
    return this.failed.has(item.sourceRef);
  }

  /** Starts copying a song in the background, so it's in Roon's library by the time it plays. */
  prepare(item: QueueItem): void {
    if (item.playKind !== 'file' || !item.filePath || this.copies.has(item.sourceRef) || this.failed.has(item.sourceRef)) return;
    this.ensure(item).catch(() => {});
  }

  /** Copies the song into Roon's folder unless it's there already. */
  ensure(item: QueueItem): Promise<LibraryTrack> {
    const existing = this.copies.get(item.sourceRef);
    if (existing) return existing;
    const job = this.jobs.use(() => this.copy(item));
    this.copies.set(item.sourceRef, job);
    job.catch((err: Error) => {
      this.copies.delete(item.sourceRef);
      this.failed.add(item.sourceRef);
      this.log.warn({ itemId: item.id, err: err.message }, 'could not add the song to Roon’s library');
    });
    return job;
  }

  private async copy(item: QueueItem): Promise<LibraryTrack> {
    const root = this.root;
    if (!root || (await this.check()) !== 'ok') throw new Error('Roon’s folder can’t be reached.');
    if (!item.filePath) throw new Error('The song has no file.');
    const format = outputFormat(item.filePath);
    const folder = join(root, FOLDER_NAME);
    const track: LibraryTrack = { path: join(folder, `${fileStem(item)}${format.ext}`), title: item.title, artist: item.artist };
    if (await exists(track.path)) return track;

    // Not recursive: if Roon's folder isn't mounted, don't create it on this Mac.
    await mkdir(folder).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'EEXIST') throw err;
    });
    const temp = join(this.mediaDir, `roon-${item.id}${format.ext}`);
    const cover = format.cover ? await this.cover(item) : null;
    try {
      await run(this.ffmpeg, ffmpegArgs(item.filePath, cover?.path ?? null, temp, format, track), { timeoutMs: 5 * 60_000 });
      // Roon ignores the unfinished file: it has no audio file extension until it's complete.
      await copyFile(temp, `${track.path}.part`);
      await rename(`${track.path}.part`, track.path);
      this.log.info({ itemId: item.id, file: basename(track.path) }, 'added to Roon’s library');
      return track;
    } finally {
      await rm(temp, { force: true });
      if (cover?.temporary) await rm(cover.path, { force: true });
    }
  }

  /** The song's artwork as a file: the local copy, or downloaded. */
  private async cover(item: QueueItem): Promise<{ path: string; temporary: boolean } | null> {
    const url = item.artworkUrl;
    if (!url) return null;
    if (url.startsWith('/art/')) {
      const path = join(this.mediaDir, basename(url));
      return (await exists(path)) ? { path, temporary: false } : null;
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
      await assertPublicHost(parsed);
      const res = await fetch(parsed, { signal: AbortSignal.timeout(8_000) });
      const type = res.headers.get('content-type') ?? '';
      if (!res.ok || !type.startsWith('image/')) return null;
      const data = Buffer.from(await res.arrayBuffer());
      if (data.length > MAX_COVER_BYTES) return null;
      const path = join(this.mediaDir, `roon-cover-${item.id}`);
      await writeFile(path, data);
      return { path, temporary: true };
    } catch {
      return null;
    }
  }
}

/** MP3, AAC/ALAC and FLAC files are copied as they are; lossless files become FLAC, the rest AAC. */
export function outputFormat(path: string): Format {
  const ext = extname(path).toLowerCase();
  if (ext === '.mp3') return { ext: '.mp3', muxer: 'mp3', audio: ['-c:a', 'copy'], cover: true };
  if (ext === '.m4a') return { ext: '.m4a', muxer: 'mp4', audio: ['-c:a', 'copy'], cover: true };
  if (ext === '.flac') return { ext: '.flac', muxer: 'flac', audio: ['-c:a', 'copy'], cover: true };
  if (['.wav', '.aif', '.aiff'].includes(ext)) return { ext: '.flac', muxer: 'flac', audio: ['-c:a', 'flac'], cover: true };
  return { ext: '.m4a', muxer: 'mp4', audio: ['-c:a', 'aac', '-b:a', '256k'], cover: true };
}

export function ffmpegArgs(input: string, cover: string | null, output: string, format: Format, tags: { title: string; artist: string | null }): string[] {
  const args = ['-y', '-loglevel', 'error', '-i', input];
  if (cover) args.push('-i', cover);
  args.push('-map', '0:a:0');
  if (cover) args.push('-map', '1:v:0', '-c:v', 'mjpeg', '-disposition:v:0', 'attached_pic');
  args.push(...format.audio, '-map_metadata', '-1');
  const meta: [string, string | null][] = [
    ['title', tags.title],
    ['artist', tags.artist],
    ['album', ALBUM],
    ['album_artist', 'Various Artists'],
    ['comment', 'Added by Badger Audio'],
  ];
  for (const [key, value] of meta) if (value) args.push('-metadata', `${key}=${value}`);
  if (format.muxer === 'mp3') args.push('-id3v2_version', '3');
  args.push('-f', format.muxer, output);
  return args;
}

/** "Artist - Title [a1b2c3d4]": readable, and the same for the same song at every party. */
export function fileStem(item: Pick<QueueItem, 'title' | 'artist' | 'sourceRef'>): string {
  const name = (item.artist ? `${item.artist} - ${item.title}` : item.title)
    .replace(/[/\\:*?"<>|\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+/, '')
    .trim()
    .slice(0, 100)
    .trim();
  const hash = createHash('sha1').update(item.sourceRef).digest('hex').slice(0, 8);
  return `${name || 'Untitled'} [${hash}]`;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
