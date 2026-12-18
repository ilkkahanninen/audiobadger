import { createHash } from 'node:crypto';
import { basename, extname, join } from 'node:path';
import { MAX_SCORE, primaryArtist, scoreTrack, searchTitle } from '../roon/match.ts';
import { run } from './proc.ts';

/** The song a cover is wanted for. */
export interface CoverTarget {
  title: string;
  artist: string | null;
  durationMs: number | null;
}

/** A song in Deezer's search results, as much of it as is used. */
export interface DeezerHit {
  title: string;
  artist?: { name?: string };
  /** Seconds. */
  duration?: number;
  album?: { cover_xl?: string | null };
}

/**
 * The cover of the hit that's the wanted recording: the same title and artist (as Roon's
 * results are matched), the length closest to the song's breaking ties. Null without an artist:
 * a title alone finds other songs.
 */
export function pickDeezerHit(target: CoverTarget, hits: readonly DeezerHit[]): string | null {
  if (!target.artist) return null;
  let best: { cover: string; score: number } | null = null;
  hits.forEach((hit, i) => {
    const cover = hit.album?.cover_xl;
    if (!cover?.startsWith('https://')) return;
    const score = scoreTrack(target, { title: hit.title, subtitle: hit.artist?.name ?? '' }, i);
    if (score === null || score >= MAX_SCORE) return;
    // A second off counts a fifth, up to a minute.
    const off = target.durationMs && hit.duration ? Math.min(Math.abs(target.durationMs / 1000 - hit.duration), 60) / 5 : 0;
    if (!best || score + off < best.score) best = { cover, score: score + off };
  });
  return (best as { cover: string } | null)?.cover ?? null;
}

/**
 * Finds the song's release on Deezer, whose search needs no account or key, and gives its
 * 1000×1000 cover. Null if it isn't found; rejects if Deezer can't be asked (offline, say).
 */
export async function deezerCover(target: CoverTarget, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  if (!target.artist) return null;
  const url = new URL('https://api.deezer.com/search');
  // A plain search: Deezer's `artist:"…" track:"…"` misses some artists (like Darude), and the
  // hits are checked for the right artist and title anyway.
  url.searchParams.set('q', `${primaryArtist(target.artist)} ${searchTitle(target.title)}`);
  url.searchParams.set('limit', '10');
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`Deezer answered ${res.status}`);
  // Deezer reports errors (like going over its quota) in a body without a list.
  const body = (await res.json()) as { data?: unknown };
  if (!Array.isArray(body.data)) throw new Error('Deezer gave no search results');
  return pickDeezerHit(target, body.data as DeezerHit[]);
}

/** Color schemes that look good as a cover; each song gets one by its seed. */
const PALETTES = ['plasma', 'cool', 'magma', 'fiery', 'intensity'] as const;

export function paletteFor(seed: string): (typeof PALETTES)[number] {
  return PALETTES[createHash('sha1').update(seed).digest()[0]! % PALETTES.length]!;
}

/**
 * Draws a square cover from the song itself: its spectrum over the whole song, left to right,
 * mirrored so the bass meets in the middle and the treble fades out at the top and bottom edges.
 * The loudest 60 dB are colored, so quiet parts stay dark. Mono at 32 kHz: nothing above 16 kHz,
 * where compressed files are mostly empty (the filter's own `stop` option is 4× slower). About
 * 1 s for a 3-minute song.
 */
export async function drawSpectrum(audioPath: string, outPath: string, seed: string): Promise<void> {
  const spectrum = `aformat=channel_layouts=mono,aresample=32000,showspectrumpic=s=1000x500:legend=0:fscale=log:drange=60:color=${paletteFor(seed)}`;
  await run(
    'ffmpeg',
    [
      ...['-hide_banner', '-loglevel', 'error', '-y', '-i', audioPath],
      ...['-filter_complex', `[0:a:0]${spectrum},split[top][b];[b]vflip[bottom];[top][bottom]vstack[cover]`],
      // JPEG quality 7 looks the same as 3 in the fine lines, at half the size (about 200 KB).
      ...['-map', '[cover]', '-frames:v', '1', '-q:v', '7', outPath],
    ],
    { timeoutMs: 2 * 60_000 },
  );
}

interface Logger {
  warn(obj: unknown, msg?: string): void;
}

/** Covers for songs whose files have none. */
export class CoverArt {
  constructor(
    /** Where artwork is kept, served at /art/. */
    private readonly artDir: string,
    private readonly log: Logger,
    private readonly lookup: (target: CoverTarget) => Promise<string | null> = deezerCover,
    private readonly draw: (audioPath: string, outPath: string, seed: string) => Promise<void> = drawSpectrum,
  ) {}

  /**
   * The release's cover when Deezer finds the song, else a picture drawn from the file (seeded by
   * the song's sourceRef, so a song gets the same colors each time). Null if neither can be had.
   */
  async forFile(filePath: string, song: CoverTarget & { sourceRef: string }): Promise<string | null> {
    try {
      const found = await this.lookup(song);
      if (found) return found;
    } catch (err) {
      this.log.warn({ title: song.title, err: (err as Error).message }, 'could not look for a cover on Deezer');
    }
    const file = `${basename(filePath, extname(filePath))}-spectrum.jpg`;
    try {
      await this.draw(filePath, join(this.artDir, file), song.sourceRef);
      return `/art/${file}`;
    } catch (err) {
      this.log.warn({ filePath, err: (err as Error).message }, 'could not draw a cover');
      return null;
    }
  }
}
