import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config.ts';
import { openDb } from '../db/db.ts';
import { Store } from '../db/store.ts';
import { YtDlpError, type YtDlp, type YtInfo, type YtSearchResult } from '../media/ytdlp.ts';
import type { Collection } from '../resolve/collections.ts';
import { SourceMonitor } from '../sources.ts';
import { QueueService, UserError } from './queue-service.ts';

const collections = vi.hoisted(() => ({ spotify: vi.fn(), tidal: vi.fn() }));
vi.mock('../resolve/collections.ts', () => ({
  spotifyCollection: collections.spotify,
  tidalCollection: collections.tidal,
}));

const silent = { info() {}, warn() {}, error() {} };
const SP = '4uLU6hMCjMI75M1A2tKUQC';

const playlist: Collection = {
  kind: 'playlist',
  title: 'Mix',
  by: 'Someone',
  artworkUrl: null,
  tracks: [
    { link: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', title: 'Short', artist: 'A', durationMs: 200_000 },
    { link: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', title: 'Long', artist: 'B', durationMs: 13 * 60_000 },
    { link: 'https://www.youtube.com/watch?v=ccccccccccc', title: 'Unknown length', artist: null, durationMs: null },
  ],
  truncated: false,
};

function song(id: string): YtInfo {
  const url = `https://www.youtube.com/watch?v=${id}`;
  return { sourceRef: `Youtube:${id}`, webpageUrl: url, title: `Song ${id}`, artist: 'A', durationMs: 200_000, artworkUrl: null, isLive: false };
}

function setup() {
  const store = new Store(openDb(':memory:'));
  const resolve = vi.fn(async (url: string): Promise<YtInfo | { playlist: Collection }> =>
    url.includes('list=') ? { playlist } : song(new URL(url).searchParams.get('v')!),
  );
  // Downloads never finish, so added songs stay waiting.
  const search = vi.fn(async (_query: string, _count?: number): Promise<YtSearchResult[]> => found);
  const ytdlp = { resolve, download: () => new Promise(() => {}), search, version: async () => '1' } as unknown as YtDlp;
  const dir = mkdtempSync(join(tmpdir(), 'audiobadger-test-'));
  const config = { mediaDir: dir, uploadsDir: dir, port: 0 } as AppConfig;
  const queue = new QueueService(store, config, ytdlp, new SourceMonitor(ytdlp, []), silent);
  const user = store.createUser('ann', 'hash-ann');
  return { store, queue, resolve, search, user };
}

const found: YtSearchResult[] = [
  {
    id: 'dQw4w9WgXcQ',
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    title: 'Never Gonna Give You Up',
    channel: 'Rick Astley - Topic',
    durationMs: 213_000,
    artworkUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg',
  },
  {
    id: 'ddddddddddd',
    url: 'https://www.youtube.com/watch?v=ddddddddddd',
    title: 'Ten hours of it',
    channel: 'Someone',
    durationMs: 36_000_000,
    artworkUrl: null,
  },
];

const PLAYLIST_LINK = 'https://www.youtube.com/playlist?list=PLx';

describe('submitLink', () => {
  it('lists a playlist’s songs instead of adding them', async () => {
    const { store, queue, user } = setup();
    const result = await queue.submitLink(user, PLAYLIST_LINK);
    expect(result).toEqual({
      collection: {
        kind: 'playlist',
        title: 'Mix',
        by: 'Someone',
        artworkUrl: null,
        sourceKind: 'ytdlp',
        tracks: [
          { ...playlist.tracks[0], problem: null },
          { ...playlist.tracks[1], problem: 'Longer than 12 minutes' },
          { ...playlist.tracks[2], problem: null },
        ],
        truncated: false,
        room: 3,
      },
    });
    expect(store.countActiveForUser(user.id)).toBe(0);
  });

  it('counts the songs the guest already has waiting', async () => {
    const { queue, user } = setup();
    const added = await queue.submitLink(user, 'https://www.youtube.com/watch?v=ddddddddddd');
    expect(added).toMatchObject({ item: { title: 'Song ddddddddddd', status: 'pending' }, duplicate: false });
    expect(await queue.submitLink(user, PLAYLIST_LINK)).toMatchObject({ collection: { room: 2 } });
  });

  it('turns a guest without room away before reading the playlist', async () => {
    const { store, queue, resolve, user } = setup();
    store.updateSettings({ maxQueuedPerUser: 1 });
    await queue.submitLink(user, 'https://www.youtube.com/watch?v=ddddddddddd');
    resolve.mockClear();
    await expect(queue.submitLink(user, PLAYLIST_LINK)).rejects.toThrow('You already have 1 song in the queue');
    expect(resolve).not.toHaveBeenCalled();
  });

  it('lists Spotify and TIDAL albums and playlists', async () => {
    const { queue, user } = setup();
    collections.spotify.mockResolvedValueOnce({ ...playlist, kind: 'album' });
    expect(await queue.submitLink(user, `https://open.spotify.com/album/${SP}?si=x`)).toMatchObject({
      collection: { kind: 'album', sourceKind: 'spotify', room: 3 },
    });
    expect(collections.spotify).toHaveBeenLastCalledWith('album', SP);

    collections.tidal.mockResolvedValueOnce(playlist);
    expect(await queue.submitLink(user, 'https://tidal.com/browse/playlist/1b418bb8-90a7-4f87-901d-707993838346')).toMatchObject({
      collection: { kind: 'playlist', sourceKind: 'tidal' },
    });
    expect(collections.tidal).toHaveBeenLastCalledWith('playlist', '1b418bb8-90a7-4f87-901d-707993838346');
  });

  it('explains what can’t be listed', async () => {
    const { queue, user } = setup();
    await expect(queue.submitLink(user, `https://open.spotify.com/artist/${SP}`)).rejects.toThrow(
      'That\'s a Spotify artist, not a song. Share a single song, an album or a playlist instead.',
    );
    collections.spotify.mockResolvedValueOnce(null);
    await expect(queue.submitLink(user, `https://open.spotify.com/album/${SP}`)).rejects.toThrow('Couldn’t read that Spotify album.');
    collections.spotify.mockResolvedValueOnce({ ...playlist, tracks: [] });
    await expect(queue.submitLink(user, `https://open.spotify.com/playlist/${SP}`)).rejects.toThrow(
      'That playlist has no songs that can be added.',
    );
  });
});

describe('addLink', () => {
  it('still wants a single song', async () => {
    const { queue, user } = setup();
    collections.spotify.mockClear();
    await expect(queue.addLink(user, PLAYLIST_LINK)).rejects.toThrow(UserError);
    await expect(queue.addLink(user, `https://open.spotify.com/album/${SP}`)).rejects.toThrow(
      'That\'s a Spotify album, not a song. Share a single song instead.',
    );
    expect(collections.spotify).not.toHaveBeenCalled();
  });
});

describe('search', () => {
  it('finds songs on YouTube, marking those too long or already queued', async () => {
    const { store, queue, search, user } = setup();
    await queue.submitLink(user, 'https://www.youtube.com/watch?v=ddddddddddd');
    expect(await queue.search(store.createUser('bob', 'hash-bob'), '  never   gonna ')).toEqual([
      {
        link: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        title: 'Never Gonna Give You Up',
        artist: 'Rick Astley',
        artworkUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg',
        durationMs: 213_000,
        problem: null,
        inQueue: null,
      },
      {
        link: 'https://www.youtube.com/watch?v=ddddddddddd',
        title: 'Ten hours of it',
        artist: 'Someone',
        artworkUrl: null,
        durationMs: 36_000_000,
        problem: 'Longer than 12 minutes',
        inQueue: 'waiting',
      },
    ]);
    expect(search).toHaveBeenCalledWith('never gonna', 12);
  });

  it('remembers results for a while, but not whether songs are queued', async () => {
    const { queue, search, user } = setup();
    await queue.search(user, 'Never Gonna');
    await queue.submitLink(user, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    const again = await queue.search(user, 'never  gonna');
    expect(search).toHaveBeenCalledTimes(1);
    expect(again[0]!.inQueue).toBe('yours');
  });

  it('explains a failed search', async () => {
    const { queue, search, user } = setup();
    search.mockRejectedValueOnce(new YtDlpError('HTTP Error 429'));
    await expect(queue.search(user, 'anything')).rejects.toThrow('Searching isn’t working right now. Paste a link instead.');
    await expect(queue.search(user, '   ')).rejects.toThrow(UserError);
  });
});
