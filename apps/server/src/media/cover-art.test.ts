import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CoverArt, deezerCover, drawSpectrum, paletteFor, pickDeezerHit, type DeezerHit } from './cover-art.ts';

const cover = (id: string) => `https://cdn-images.dzcdn.net/images/cover/${id}/1000x1000-000000-80-0-0.jpg`;
const hit = (title: string, artist: string, duration: number, id: string): DeezerHit => ({ title, artist: { name: artist }, duration, album: { cover_xl: cover(id) } });

// As Deezer answered `artist:"Daft Punk" track:"One More Time"` (2026-12-18).
const ONE_MORE_TIME = [
  hit('One More Time', 'Daft Punk', 320, 'discovery'),
  hit('One More Time (Short Radio Edit)', 'Daft Punk', 235, 'single'),
  hit('One More Time / Aerodynamic', 'Daft Punk', 370, 'alive-2007'),
];

describe('pickDeezerHit', () => {
  it('takes the same song by the same artist', () => {
    expect(pickDeezerHit({ title: 'One More Time', artist: 'Daft Punk', durationMs: 320_000 }, ONE_MORE_TIME)).toBe(cover('discovery'));
  });

  it('breaks ties by length', () => {
    const hits = [hit('Sandstorm', 'Darude', 450, 'extended-album'), hit('Sandstorm', 'Darude', 225, 'single')];
    expect(pickDeezerHit({ title: 'Sandstorm', artist: 'Darude', durationMs: 226_000 }, hits)).toBe(cover('single'));
    expect(pickDeezerHit({ title: 'Sandstorm', artist: 'Darude', durationMs: null }, hits)).toBe(cover('extended-album'));
  });

  it('takes a version only when that version is wanted', () => {
    expect(pickDeezerHit({ title: 'One More Time (Short Radio Edit)', artist: 'Daft Punk', durationMs: 235_000 }, ONE_MORE_TIME)).toBe(
      cover('single'),
    );
    expect(pickDeezerHit({ title: 'One More Time', artist: 'Daft Punk', durationMs: 235_000 }, ONE_MORE_TIME.slice(1))).toBeNull();
  });

  it('finds nothing for another artist, a title alone, or a hit without a cover', () => {
    expect(pickDeezerHit({ title: 'One More Time', artist: 'Britney Spears', durationMs: null }, ONE_MORE_TIME)).toBeNull();
    expect(pickDeezerHit({ title: 'One More Time', artist: null, durationMs: null }, ONE_MORE_TIME)).toBeNull();
    const noCover = [{ ...ONE_MORE_TIME[0]!, album: { cover_xl: null } }, { ...ONE_MORE_TIME[0]!, album: { cover_xl: 'http://example.com/a.jpg' } }];
    expect(pickDeezerHit({ title: 'One More Time', artist: 'Daft Punk', durationMs: null }, noCover)).toBeNull();
  });
});

describe('deezerCover', () => {
  const answer = (status: number, body: unknown) => vi.fn(async (_url: URL | RequestInfo, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));

  it('searches by the first artist and the title without its extras', async () => {
    const fetch = answer(200, { data: ONE_MORE_TIME, total: 3 });
    const found = await deezerCover({ title: 'One More Time (Remastered)', artist: 'Daft Punk & Romanthony', durationMs: 320_000 }, fetch);
    expect(found).toBe(cover('discovery'));
    const url = new URL(String(fetch.mock.calls[0]![0]));
    expect(url.origin + url.pathname).toBe('https://api.deezer.com/search');
    expect(url.searchParams.get('q')).toBe('Daft Punk One More Time');
    expect(fetch.mock.calls[0]![1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('doesn’t ask without an artist', async () => {
    const fetch = answer(200, { data: ONE_MORE_TIME });
    expect(await deezerCover({ title: 'One More Time', artist: null, durationMs: null }, fetch)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails when Deezer can’t be asked', async () => {
    const target = { title: 'One More Time', artist: 'Daft Punk', durationMs: null };
    await expect(deezerCover(target, answer(503, {}))).rejects.toThrow('503');
    await expect(deezerCover(target, answer(200, { error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } }))).rejects.toThrow();
    await expect(deezerCover(target, vi.fn(async () => new Response('<html>', { status: 200 })))).rejects.toThrow();
    await expect(
      deezerCover(
        target,
        vi.fn(async () => {
          throw new TypeError('fetch failed');
        }),
      ),
    ).rejects.toThrow('fetch failed');
  });
});

describe('CoverArt', () => {
  const song = { title: 'Hit', artist: 'Known', durationMs: 200_000, sourceRef: 'upload:a.mp3' };
  const log = () => ({ warn: vi.fn() });

  it('uses the cover Deezer finds', async () => {
    const draw = vi.fn(async () => {});
    const covers = new CoverArt('/art-dir', log(), async () => cover('x'), draw);
    expect(await covers.forFile('/uploads/a.mp3', song)).toBe(cover('x'));
    expect(draw).not.toHaveBeenCalled();
  });

  it('draws one from the file when Deezer finds nothing or can’t be asked', async () => {
    const draw = vi.fn(async () => {});
    const offline = log();
    const notFound = new CoverArt('/art-dir', log(), async () => null, draw);
    const failing = new CoverArt(
      '/art-dir',
      offline,
      async () => {
        throw new Error('fetch failed');
      },
      draw,
    );
    expect(await notFound.forFile('/uploads/a.mp3', song)).toBe('/art/a-spectrum.jpg');
    expect(await failing.forFile('/uploads/a.mp3', song)).toBe('/art/a-spectrum.jpg');
    expect(draw).toHaveBeenCalledWith('/uploads/a.mp3', '/art-dir/a-spectrum.jpg', 'upload:a.mp3');
    expect(offline.warn).toHaveBeenCalledOnce();
  });

  it('gives none when it can’t draw either', async () => {
    const warnings = log();
    const covers = new CoverArt(
      '/art-dir',
      warnings,
      async () => null,
      async () => {
        throw new Error('ffmpeg exited with 1');
      },
    );
    expect(await covers.forFile('/uploads/a.mp3', song)).toBeNull();
    expect(warnings.warn).toHaveBeenCalledOnce();
  });
});

describe('paletteFor', () => {
  it('gives a song the same colors every time, and songs different ones', () => {
    expect(paletteFor('upload:a.mp3')).toBe(paletteFor('upload:a.mp3'));
    const seen = new Set(Array.from({ length: 50 }, (_, i) => paletteFor(`upload:${i}.mp3`)));
    expect(seen.size).toBeGreaterThan(3);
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

describe.skipIf(!hasFfmpeg)('drawSpectrum, with ffmpeg', () => {
  const dir = mkdtempSync(join(tmpdir(), 'audiobadger-cover-'));
  const ffmpeg = (...args: string[]) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  const size = (path: string) =>
    execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', path]).toString().trim();

  it('draws a square JPEG from a song, also a short one at a low sample rate', async () => {
    const song = join(dir, 'song.mp3');
    ffmpeg('-f', 'lavfi', '-i', 'anoisesrc=color=pink:amplitude=0.3:duration=5:seed=1', '-ac', '2', song);
    const short = join(dir, 'short.wav');
    ffmpeg('-f', 'lavfi', '-i', 'sine=f=440:d=0.3', '-ar', '22050', short);
    for (const audio of [song, short]) {
      const out = `${audio}.jpg`;
      await drawSpectrum(audio, out, 'seed');
      expect(size(out)).toBe('1000,1000');
      expect(readFileSync(out).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    }
  });

  it('fails for a file that isn’t audio', async () => {
    const text = join(dir, 'not-audio.mp3');
    writeFileSync(text, 'hello');
    await expect(drawSpectrum(text, `${text}.jpg`, 'seed')).rejects.toThrow();
  });
});
