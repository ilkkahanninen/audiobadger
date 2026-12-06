import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SETTINGS } from '@badger/shared';
import { parseFile } from 'music-metadata';
import { describe, expect, it } from 'vitest';
import type { QueueItem } from '../db/store.ts';
import { ffmpegArgs, fileStem, FOLDER_NAME, followProgress, outputFormat, RoonLibrary } from './library.ts';

const silent = { info() {}, warn() {} };
const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

function song(extra: Partial<QueueItem> = {}): QueueItem {
  return {
    id: 7,
    sourceRef: 'Youtube:abc123',
    title: 'Morning Ferry',
    artist: 'Harbor Lights',
    playKind: 'file',
    filePath: null,
    artworkUrl: null,
    ...extra,
  } as QueueItem;
}

describe('RoonLibrary', () => {
  it('names files by artist and title, the same way at every party', () => {
    expect(fileStem(song())).toMatch(/^Harbor Lights - Morning Ferry \[[0-9a-f]{8}\]$/);
    expect(fileStem(song())).toBe(fileStem(song({ id: 99 })));
    expect(fileStem(song({ sourceRef: 'Youtube:other' }))).not.toBe(fileStem(song()));
    expect(fileStem(song({ title: 'AC/DC: "Back"?', artist: null }))).toMatch(/^AC DC Back \[/);
    expect(fileStem(song({ title: '../../etc', artist: null }))).toMatch(/^etc \[/);
  });

  it('copies MP3, AAC and FLAC as they are and converts the rest', () => {
    expect(outputFormat('/a/x.mp3')).toMatchObject({ ext: '.mp3', audio: ['-c:a', 'copy'] });
    expect(outputFormat('/a/x.webm')).toMatchObject({ ext: '.m4a', audio: ['-c:a', 'aac', '-b:a', '256k'] });
    expect(outputFormat('/a/x.WAV')).toMatchObject({ ext: '.flac', audio: ['-c:a', 'flac'] });
    const args = ffmpegArgs('/in.webm', '/cover.jpg', '/out', outputFormat('/in.webm'), { title: 'T', artist: null });
    expect(args).toContain('attached_pic');
    expect(args).toContain('album=AudioBadger');
    expect(args.some((a) => a.startsWith('artist='))).toBe(false);
    expect(args.join(' ')).toContain('-progress pipe:1');
  });

  it('follows ffmpeg’s progress, however its output is split', () => {
    const times: number[] = [];
    const feed = followProgress((ms) => times.push(ms));
    feed('frame=0\nout_time_us=1500000\nout_time_ms=1500000\nprogress=continue\nout_ti');
    feed('me_us=3250');
    feed('000\nprogress=end\n');
    expect(times).toEqual([1500, 3250]);
  });

  it.skipIf(!hasFfmpeg)('adds a song to Roon’s folder with clean tags, once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'badger-roon-'));
    const roonFolder = join(dir, 'roon');
    const media = join(dir, 'media');
    mkdirSync(roonFolder);
    mkdirSync(media);
    const input = join(media, 'item-7.webm');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', '-c:a', 'libopus', '-metadata', 'album=Junk', input]);
    const library = new RoonLibrary(() => ({ ...DEFAULT_SETTINGS, roonFolder }), media, silent);
    expect(await library.check()).toBe('ok');

    const copying = library.ensure(song({ filePath: input, durationMs: 1000 }));
    expect(library.copyProgress(song())).toEqual({ state: 'waiting' });
    const track = await copying;
    expect(library.copyProgress(song())).toBeNull();
    expect(track.path).toBe(join(roonFolder, FOLDER_NAME, `${fileStem(song())}.m4a`));
    const meta = await parseFile(track.path);
    expect(meta.common).toMatchObject({ title: 'Morning Ferry', artist: 'Harbor Lights', album: 'AudioBadger', albumArtist: 'Various Artists' });
    // No leftovers next to it or in the media folder.
    expect(readdirSync(join(roonFolder, FOLDER_NAME))).toHaveLength(1);
    expect(readdirSync(media)).toEqual(['item-7.webm']);

    // At a later party the same song is already there.
    const again = new RoonLibrary(() => ({ ...DEFAULT_SETTINGS, roonFolder }), media, silent, 'false');
    expect((await again.ensure(song({ id: 8, filePath: input }))).path).toBe(track.path);
  });

  it('doesn’t create Roon’s folder when it isn’t mounted', async () => {
    const roonFolder = join(tmpdir(), 'badger-not-mounted', 'roon');
    const library = new RoonLibrary(() => ({ ...DEFAULT_SETTINGS, roonFolder }), tmpdir(), silent);
    expect(await library.check()).toBe('unreachable');
    const item = song({ filePath: '/tmp/x.mp3' });
    await expect(library.ensure(item)).rejects.toThrow('can’t be reached');
    expect(library.hasFailed(item)).toBe(true);
    expect(existsSync(roonFolder)).toBe(false);
  });
});
