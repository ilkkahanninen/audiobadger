import type { QueueItem, Store } from '../db/store.ts';
import { run } from './proc.ts';

/**
 * How loud songs play: Spotify's loudness at its default level ("Normal"), and TIDAL's. The apps
 * play at full volume (see their adapters), so files brought to this loudness sound as loud.
 */
export const TARGET_LUFS = -14;
/** Quiet songs are raised only as far as this, so their peaks don't clip, as Spotify does. */
export const PEAK_CEILING_DBTP = -1;
/** mpv's `volume-gain` takes at most +12 dB by default. */
const MAX_GAIN_DB = 12;
const MIN_GAIN_DB = -30;
/** EBU R128 ignores everything quieter than this: a song this quiet is silence. */
const SILENCE_LUFS = -70;

export interface Loudness {
  /** Integrated loudness (EBU R128), LUFS. */
  integratedLufs: number;
  /** True peak, dBTP; -Infinity for silence. */
  truePeakDb: number;
}

/** Measures a file with ffmpeg's EBU R128 scanner: about 160 times faster than it plays. */
export async function measureLoudness(path: string): Promise<Loudness> {
  const { stderr } = await run(
    'ffmpeg',
    ['-hide_banner', '-nostats', '-i', path, '-map', '0:a:0', '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-'],
    { timeoutMs: 5 * 60_000 },
  );
  return parseEbur128(stderr);
}

/** Reads the summary that ffmpeg's ebur128 filter prints at the end. */
export function parseEbur128(stderr: string): Loudness {
  const summary = stderr.slice(stderr.lastIndexOf('Summary:'));
  const i = /\bI:\s+(-?[\d.]+|-inf) LUFS/.exec(summary)?.[1];
  const peak = /\bPeak:\s+(-?[\d.]+|-inf) dBFS/.exec(summary)?.[1];
  if (i === undefined || peak === undefined) throw new Error('ffmpeg gave no loudness for the file');
  const num = (v: string) => (v === '-inf' ? -Infinity : Number(v));
  return { integratedLufs: num(i), truePeakDb: num(peak) };
}

/** The gain, in dB, that brings a song to TARGET_LUFS: louder songs down, quieter ones up as far as their peaks allow. */
export function gainFor({ integratedLufs, truePeakDb }: Loudness): number {
  if (!Number.isFinite(integratedLufs) || integratedLufs <= SILENCE_LUFS) return 0;
  let gain = TARGET_LUFS - integratedLufs;
  if (gain > 0) gain = Math.min(gain, Math.max(0, PEAK_CEILING_DBTP - truePeakDb));
  return Math.round(Math.min(MAX_GAIN_DB, Math.max(MIN_GAIN_DB, gain)) * 10) / 10;
}

interface Logger {
  warn(obj: unknown, msg?: string): void;
}

/**
 * Each file's gain, measured once and kept with its song (`gainDb`). Songs are measured as soon as
 * their file is ready; one that hasn't been (it's from before this, or still being measured) is
 * measured when it plays.
 */
export class LoudnessGains {
  private readonly measuring = new Map<number, Promise<number>>();

  constructor(
    private readonly store: Store,
    private readonly log: Logger,
    private readonly measure: (path: string) => Promise<Loudness> = measureLoudness,
  ) {}

  /** The gain for a file, or null if it can't be measured. */
  async ofFile(path: string): Promise<number | null> {
    try {
      return gainFor(await this.measure(path));
    } catch (err) {
      this.log.warn({ path, err: (err as Error).message }, 'could not measure loudness');
      return null;
    }
  }

  /** The gain for a song's file: kept with the song, or measured now (0 if it can't be). */
  of(item: QueueItem): Promise<number> {
    const current = this.store.getItem(item.id) ?? item;
    if (current.gainDb !== null) return Promise.resolve(current.gainDb);
    const path = current.filePath;
    if (!path) return Promise.resolve(0);
    let gain = this.measuring.get(item.id);
    if (!gain) {
      gain = this.ofFile(path)
        .then((db) => {
          // Kept only while the song still has this file: it may have been deleted meanwhile.
          if (db !== null && this.store.getItem(item.id)?.filePath === path) this.store.updateItem(item.id, { gainDb: db });
          return db ?? 0;
        })
        .finally(() => this.measuring.delete(item.id));
      this.measuring.set(item.id, gain);
    }
    return gain;
  }
}
