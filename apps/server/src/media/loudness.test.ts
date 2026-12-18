import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openDb } from '../db/db.ts';
import { Store } from '../db/store.ts';
import { gainFor, LoudnessGains, measureLoudness, parseEbur128, TARGET_LUFS, type Loudness } from './loudness.ts';

// The end of ffmpeg 9.1's output for a YouTube download from a party, as measureLoudness runs it.
const LOUD_SONG = `Input #0, matroska,webm, from 'item-117.webm':
  Duration: 00:03:38.18, start: -0.007000, bitrate: 128 kb/s
[Parsed_ebur128_0 @ 0x7b68830b40] Summary:

  Integrated loudness:
    I:          -6.9 LUFS
    Threshold: -17.0 LUFS

  Loudness range:
    LRA:         2.3 LU
    Threshold: -27.0 LUFS
    LRA low:    -7.8 LUFS
    LRA high:   -5.5 LUFS

  True peak:
    Peak:        1.6 dBFS
[out#0/null @ 0x7b68830180] video:0KiB audio:40908KiB subtitle:0KiB other streams:0KiB global headers:0KiB muxing overhead: unknown
size=N/A time=00:03:38.17 bitrate=N/A speed= 179x elapsed=0:00:01.21
`;

const SILENCE = `[Parsed_ebur128_0 @ 0x1] Summary:

  Integrated loudness:
    I:         -70.0 LUFS
    Threshold:   0.0 LUFS

  True peak:
    Peak:       -inf dBFS
`;

describe('parseEbur128', () => {
  it('reads the loudness and true peak from the summary', () => {
    expect(parseEbur128(LOUD_SONG)).toEqual({ integratedLufs: -6.9, truePeakDb: 1.6 });
    expect(parseEbur128(SILENCE)).toEqual({ integratedLufs: -70, truePeakDb: -Infinity });
  });

  it('fails without a summary (not audio)', () => {
    expect(() => parseEbur128('Invalid data found when processing input')).toThrow();
  });
});

describe('gainFor', () => {
  const at = (integratedLufs: number, truePeakDb: number): Loudness => ({ integratedLufs, truePeakDb });

  it('turns loud songs down to the target, whatever their peaks', () => {
    expect(gainFor(at(-6.9, 1.6))).toBe(-7.1);
    // At the target already: a clipped master isn't turned down for its peaks.
    expect(gainFor(at(-14, 0.5))).toBe(0);
  });

  it('turns quiet songs up only as far as their peaks allow', () => {
    expect(gainFor(at(-20, -6))).toBe(5);
    expect(gainFor(at(-18, -1.5))).toBe(0.5);
    expect(gainFor(at(-18, 0))).toBe(0);
  });

  it('stays within what mpv takes, and leaves silence alone', () => {
    expect(gainFor(at(-40, -30))).toBe(12);
    expect(gainFor(at(20, 20))).toBe(-30);
    expect(gainFor(at(-70, -Infinity))).toBe(0);
    expect(gainFor(at(-Infinity, -Infinity))).toBe(0);
  });
});

describe('LoudnessGains', () => {
  function setup(measure: (path: string) => Promise<Loudness>) {
    const store = new Store(openDb(':memory:'));
    const user = store.createUser('ann', 'hash-ann');
    const item = store.insertItem({
      userId: user.id,
      sourceKind: 'upload',
      sourceRef: 'upload:a.mp3',
      url: null,
      playKind: 'file',
      playRef: null,
      filePath: '/media/a.mp3',
      title: 'A',
      artist: null,
      artworkUrl: null,
      durationMs: 200_000,
      status: 'queued',
      addedAt: 1,
    });
    const warn = vi.fn();
    return { store, item, warn, gains: new LoudnessGains(store, { warn }, measure) };
  }

  it('measures a song once, even when asked twice at once, and keeps the gain with it', async () => {
    const measure = vi.fn(async () => ({ integratedLufs: -8, truePeakDb: 0 }));
    const { store, item, gains } = setup(measure);
    expect(await Promise.all([gains.of(item), gains.of(item)])).toEqual([-6, -6]);
    expect(store.getItem(item.id)!.gainDb).toBe(-6);
    // An old copy of the item, read before it was measured, gets the kept gain.
    expect(await gains.of(item)).toBe(-6);
    expect(measure).toHaveBeenCalledTimes(1);
  });

  it('plays a song it can’t measure as it is, and tries again next time', async () => {
    const measure = vi.fn(async (): Promise<Loudness> => {
      throw new Error('ffmpeg exited with 1');
    });
    const { store, item, warn, gains } = setup(measure);
    expect(await gains.of(item)).toBe(0);
    expect(store.getItem(item.id)!.gainDb).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    await gains.of(item);
    expect(measure).toHaveBeenCalledTimes(2);
  });

  it('doesn’t keep the gain of a file the song no longer has', async () => {
    let finish = (_: Loudness) => {};
    const { store, item, gains } = setup(() => new Promise((resolve) => (finish = resolve)));
    const gain = gains.of(item);
    store.updateItem(item.id, { filePath: null });
    finish({ integratedLufs: -8, truePeakDb: 0 });
    expect(await gain).toBe(-6);
    expect(store.getItem(item.id)!.gainDb).toBeNull();
  });
});

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasFfmpeg)('measureLoudness, with ffmpeg', () => {
  const dir = mkdtempSync(join(tmpdir(), 'audiobadger-loudness-'));
  const ffmpeg = (...args: string[]) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);

  const noise = 'anoisesrc=color=pink:amplitude=0.5:duration=8:seed=1';
  // Pink noise as it is (about -21 LUFS), and turned up and limited like a loud master (about -10).
  it.each([
    ['quiet', 'anull', (gain: number) => expect(gain).toBeGreaterThan(0)],
    ['loud', 'volume=14dB,alimiter=limit=0.89:level=false', (gain: number) => expect(gain).toBeLessThan(0)],
  ])('finds the gain that brings a %s song to the target', async (name, master, expectGain) => {
    const song = join(dir, `${name}.wav`);
    ffmpeg('-f', 'lavfi', '-i', noise, '-ac', '2', '-af', master, song);
    const gain = gainFor(await measureLoudness(song));
    expectGain(gain);

    // The same song with the gain applied, as mpv plays it.
    const evened = join(dir, `${name}-evened.wav`);
    ffmpeg('-i', song, '-af', `volume=${gain}dB`, evened);
    const after = await measureLoudness(evened);
    expect(after.integratedLufs).toBeCloseTo(TARGET_LUFS, 0);
    expect(after.truePeakDb).toBeLessThanOrEqual(-1);
  });

  it('fails for a file that isn’t audio', async () => {
    const text = join(dir, 'not-audio.mp3');
    execFileSync('sh', ['-c', `echo hello > '${text}'`]);
    await expect(measureLoudness(text)).rejects.toThrow();
  });
});
