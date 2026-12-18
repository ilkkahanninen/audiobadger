import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it, vi, type Mock } from 'vitest';
import type { AppConfig } from '../config.ts';
import { openDb } from '../db/db.ts';
import { Store, type User } from '../db/store.ts';
import { CoverArt, type CoverTarget } from '../media/cover-art.ts';
import { LoudnessGains, type Loudness } from '../media/loudness.ts';
import { YtDlpError, type YtDlp, type YtInfo, type YtSearchResult } from '../media/ytdlp.ts';
import type { Collection } from '../resolve/collections.ts';
import { SourceMonitor } from '../sources.ts';
import { QueueService, roonSourceRef, UserError, type FoundSong, type NativeCheck, type Searchers } from './queue-service.ts';

const collections = vi.hoisted(() => ({ spotify: vi.fn(), tidal: vi.fn() }));
vi.mock('../resolve/collections.ts', () => ({
  spotifyCollection: collections.spotify,
  tidalCollection: collections.tidal,
}));
const tidalMetadata = vi.hoisted(() => vi.fn());
vi.mock('../resolve/providers.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../resolve/providers.ts')>()),
  tidalMetadata,
}));

// Downloads never finish unless a test says otherwise, so added songs stay waiting.
const fileDownload = vi.hoisted(() => vi.fn((_url: string, _path: string, _maxBytes: number) => new Promise<void>(() => {})));
vi.mock('../media/download.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../media/download.ts')>();
  const { isIP } = await import('node:net');
  return {
    ...actual,
    // No name lookups in tests: names count as public, and addresses are checked.
    assertPublicHost: async (url: URL) => {
      if (isIP(url.hostname.replace(/^\[|\]$/g, ''))) await actual.assertPublicHost(url);
    },
    downloadAudioFile: fileDownload,
  };
});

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
  return { sourceRef: `Youtube:${id}`, webpageUrl: url, title: `Song ${id}`, artist: 'A', durationMs: 200_000, artworkUrl: null, isLive: false, previewOnly: false };
}

function setup(
  nativeCheck: NativeCheck | null = null,
  searchers: Searchers = {},
  gains?: (store: Store) => LoudnessGains,
  covers?: (dir: string) => CoverArt,
) {
  const store = new Store(openDb(':memory:'));
  const resolve = vi.fn(async (url: string): Promise<YtInfo | { playlist: Collection }> =>
    url.includes('list=') ? { playlist } : song(new URL(url).searchParams.get('v')!),
  );
  // Downloads never finish, so added songs stay waiting.
  const search = vi.fn(async (_query: string, _count?: number, site?: string): Promise<YtSearchResult[]> => (site === 'soundcloud' ? soundcloudFound : found));
  const download = vi.fn((_url: string, _outBase: string, _sites?: string) => new Promise<string>(() => {}));
  const ytdlp = { resolve, download, search, version: async () => '1' } as unknown as YtDlp;
  const dir = mkdtempSync(join(tmpdir(), 'audiobadger-test-'));
  const config = { mediaDir: dir, uploadsDir: dir, port: 0 } as AppConfig;
  const queue = new QueueService(store, config, ytdlp, new SourceMonitor(ytdlp, []), silent, {
    nativeCheck,
    nativeRetryMs: [1, 1, 1],
    searchers,
    gains: gains?.(store) ?? null,
    covers: covers?.(dir) ?? null,
  });
  const user = store.createUser('ann', 'hash-ann');
  return { store, queue, resolve, download, search, user, dir };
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

const soundcloudFound: YtSearchResult[] = [
  {
    id: '30117384',
    url: 'https://soundcloud.com/someone/get-lucky-cover',
    title: 'Get Lucky (cover)',
    channel: 'Someone',
    durationMs: 201_500,
    artworkUrl: null,
  },
  {
    id: '88335161',
    url: 'https://soundcloud.com/eldjkb/get-lucky-original-version',
    title: 'Get Lucky [Original Version] - Daft Punk',
    channel: 'DJ KB',
    durationMs: 246_381,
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

describe('adding at the same time', () => {
  const LINK = 'https://tidal.com/browse/track/777';

  it('adds a song once when two guests add it together; the second one is a vote', async () => {
    const meta = { title: 'Together', artist: 'A', artworkUrl: null, durationMs: 200_000 };
    tidalMetadata.mockResolvedValueOnce(meta).mockResolvedValueOnce(meta);
    const { queue, store, user } = setup(async () => true);
    const bob = store.createUser('bob', 'hash-bob');
    const results = await Promise.all([queue.addLink(user, LINK), queue.addLink(bob, LINK)]);
    expect(results.map((r) => [r.duplicate, r.voted])).toEqual([
      [false, false],
      [true, true],
    ]);
    expect(store.listItems(['queued'])).toHaveLength(1);
  });

  it('keeps a guest to their limit when they add songs together', async () => {
    const { queue, store, user } = setup();
    store.updateSettings({ maxQueuedPerUser: 1 });
    const results = await Promise.allSettled([
      queue.submitLink(user, 'https://www.youtube.com/watch?v=eeeeeeeeeee'),
      queue.submitLink(user, 'https://www.youtube.com/watch?v=fffffffffff'),
    ]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(store.countActiveForUser(user.id)).toBe(1);
  });
});

describe('links to the local network', () => {
  it('are refused before yt-dlp opens them', async () => {
    const { queue, resolve, user } = setup();
    for (const link of ['http://192.168.1.1/cgi-bin/reboot', 'http://127.0.0.1:8420/', 'http://[::ffff:127.0.0.1]:8420/']) {
      await expect(queue.submitLink(user, link)).rejects.toThrow('Links to local network addresses are not allowed.');
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it('are refused for audio files too, written in any form', async () => {
    const { queue, user } = setup();
    await expect(queue.submitLink(user, 'http://[::ffff:7f00:1]:8420/x.mp3')).rejects.toThrow(
      'Links to local network addresses are not allowed.',
    );
  });
});

describe('an audio file link', () => {
  it('is named from the link, even with a broken escape in it', async () => {
    const { queue, user } = setup();
    const { item } = await queue.addLink(user, 'https://example.com/Mix%20100%.mp3');
    expect(item).toMatchObject({ sourceKind: 'direct', title: 'Mix 100%', status: 'pending' });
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
        key: 'Youtube:dQw4w9WgXcQ',
        link: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        roon: null,
        title: 'Never Gonna Give You Up',
        artist: 'Rick Astley',
        artworkUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg',
        durationMs: 213_000,
        problem: null,
        inQueue: null,
      },
      {
        key: 'Youtube:ddddddddddd',
        link: 'https://www.youtube.com/watch?v=ddddddddddd',
        roon: null,
        title: 'Ten hours of it',
        artist: 'Someone',
        artworkUrl: null,
        durationMs: 36_000_000,
        problem: 'Longer than 12 minutes',
        inQueue: 'waiting',
      },
    ]);
    expect(search).toHaveBeenCalledWith('never gonna', 12, 'youtube');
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

describe('a TIDAL song Roon doesn’t find when it’s added', () => {
  const LINK = 'https://tidal.com/browse/track/12345';
  const MISS = 'Roon couldn’t find that song.';
  tidalMetadata.mockResolvedValue({ title: 'Entropy', artist: 'King Gizzard & The Lizard Wizard', artworkUrl: null, durationMs: 445_000 });
  /** A Roon that finds the song on the nth search, or never. */
  const roonFinding = (nth = Infinity) => {
    const check: Mock<NativeCheck> = vi.fn(async () => (check.mock.calls.length >= nth ? true : MISS));
    return check;
  };

  it('waits while Roon is asked again, and plays from TIDAL when it’s found', async () => {
    const check = roonFinding(3);
    const { queue, store, search, user } = setup(check);
    const { item } = await queue.addLink(user, LINK);
    expect(item).toMatchObject({ status: 'pending', playKind: 'tidal', fallback: null });
    await vi.waitFor(() => expect(store.getItem(item.id)?.status).toBe('queued'));
    expect(store.getItem(item.id)).toMatchObject({ playKind: 'tidal', fallback: null });
    expect(check).toHaveBeenCalledTimes(3);
    expect(search).not.toHaveBeenCalled();
  });

  it('is found on YouTube after the last miss', async () => {
    const check = roonFinding();
    const { queue, store, search, user } = setup(check);
    const { item } = await queue.addLink(user, LINK);
    await vi.waitFor(() => expect(search).toHaveBeenCalled());
    expect(check).toHaveBeenCalledTimes(4);
    expect(store.getItem(item.id)).toMatchObject({ playKind: 'file', fallback: 'youtube' });
  });

  it('is asked about again before saying no, when YouTube is off', async () => {
    const { queue, store, user } = setup(roonFinding(2));
    store.updateSettings({ youtubeFallback: false });
    const { item } = await queue.addLink(user, LINK);
    expect(item).toMatchObject({ status: 'queued', playKind: 'tidal', fallback: null });

    const never = setup(roonFinding());
    never.store.updateSettings({ youtubeFallback: false });
    await expect(never.queue.addLink(never.user, LINK)).rejects.toThrow(MISS);
    expect(never.store.listItems(['pending', 'queued'])).toEqual([]);
  });

  it('isn’t looked for any more once it’s removed', async () => {
    const check = roonFinding();
    const { queue, store, search, user } = setup(check);
    const { item } = await queue.addLink(user, LINK);
    queue.remove(item.id);
    await new Promise((r) => setTimeout(r, 30));
    expect(check).toHaveBeenCalledTimes(1);
    expect(search).not.toHaveBeenCalled();
    expect(store.getItem(item.id)).toMatchObject({ status: 'removed', fallback: null });
  });
});

describe('searching Roon and TIDAL', () => {
  const tidalSong = (id: string, title: string, durationMs = 200_000): FoundSong => ({
    sourceRef: `tidal:track:${id}`,
    link: `https://tidal.com/browse/track/${id}`,
    roon: null,
    title,
    artist: 'Daft Punk',
    artworkUrl: null,
    durationMs,
  });
  const roonSong = (title: string, artist: string): FoundSong => ({
    sourceRef: roonSourceRef(title, artist),
    link: null,
    roon: { title, artist, imageKey: 'k1' },
    title,
    artist,
    artworkUrl: '/api/roon/image/k1',
    durationMs: null,
  });

  it('searches the chosen source, lists each song once, and remembers each source’s results apart', async () => {
    const tidal = vi.fn(async () => [tidalSong('1', 'Get Lucky'), tidalSong('1', 'Get Lucky'), tidalSong('2', 'Long', 13 * 60_000)]);
    const roon = vi.fn(async () => [roonSong('Get Lucky', 'Daft Punk')]);
    const { queue, search, user } = setup(null, { tidal, roon });

    const found = await queue.search(user, 'get lucky', 'tidal');
    expect(found.map((r) => [r.key, r.link, r.problem])).toEqual([
      ['tidal:track:1', 'https://tidal.com/browse/track/1', null],
      ['tidal:track:2', 'https://tidal.com/browse/track/2', 'Longer than 12 minutes'],
    ]);
    await queue.search(user, 'Get  Lucky', 'tidal');
    expect(tidal).toHaveBeenCalledTimes(1);

    expect(await queue.search(user, 'get lucky', 'roon')).toEqual([
      expect.objectContaining({ key: roonSourceRef('Get Lucky', 'Daft Punk'), link: null, roon: { title: 'Get Lucky', artist: 'Daft Punk', imageKey: 'k1' } }),
    ]);
    expect(search).not.toHaveBeenCalled();
  });

  it('marks a TIDAL result that’s already in the queue', async () => {
    tidalMetadata.mockResolvedValueOnce({ title: 'Get Lucky', artist: 'Daft Punk', artworkUrl: null, durationMs: null });
    const { queue, store, user } = setup(async () => true, { tidal: async () => [tidalSong('12345', 'Get Lucky')] });
    await queue.submitLink(user, 'https://tidal.com/browse/track/12345');
    expect((await queue.search(store.createUser('bob', 'hash-bob'), 'get lucky', 'tidal'))[0]!.inQueue).toBe('waiting');
  });

  it('explains a failed search, and a source that isn’t set up', async () => {
    const { queue, user } = setup(null, {
      tidal: async () => {
        throw new Error('TIDAL answered 500.');
      },
    });
    await expect(queue.search(user, 'anything', 'tidal')).rejects.toThrow('Searching TIDAL isn’t working right now. Try another tab, or paste a link.');
    await expect(queue.search(user, 'anything', 'roon')).rejects.toThrow('Searching Roon isn’t available right now.');
  });
});

describe('a song found on Roon', () => {
  const song = { title: 'Get Lucky', artist: 'Daft Punk', artworkUrl: '/api/roon/image/k1' };
  const ref = roonSourceRef('Get Lucky', 'Daft Punk');

  it('plays through Roon when Roon finds it', async () => {
    const check: Mock<NativeCheck> = vi.fn(async () => true as const);
    const { queue, user } = setup(check);
    const { item } = await queue.addRoonTrack(user, song);
    expect(item).toMatchObject({ sourceKind: 'roon', playKind: 'roon', status: 'queued', url: null, sourceRef: ref, playRef: ref });
    expect(item.artworkUrl).toBe('/api/roon/image/k1');
    expect(check).toHaveBeenCalledWith('roon', expect.objectContaining({ title: 'Get Lucky', artist: 'Daft Punk' }));
  });

  it('is found on YouTube when Roon isn’t playing songs', async () => {
    const { queue, store, search, user } = setup(async () => 'Roon isn’t playing songs right now.');
    const { item } = await queue.addRoonTrack(user, song);
    expect(item.status).toBe('pending');
    await vi.waitFor(() => expect(search).toHaveBeenCalled());
    expect(store.getItem(item.id)).toMatchObject({ playKind: 'file', fallback: 'youtube' });
  });

  it('becomes a vote when someone else adds it too, and can be added again from the history', async () => {
    const { queue, store, user } = setup(async () => true);
    const { item } = await queue.addRoonTrack(user, song);
    const bob = store.createUser('bob', 'hash-bob');
    expect(await queue.addRoonTrack(bob, { ...song, title: 'get lucky' })).toMatchObject({ duplicate: true, voted: true });

    store.updateItem(item.id, { status: 'played', endedAt: Date.now() });
    const again = await queue.addAgain(bob, item.id);
    expect(again.duplicate).toBe(false);
    expect(again.item).toMatchObject({ sourceKind: 'roon', title: 'Get Lucky', userId: bob.id, artworkUrl: '/api/roon/image/k1' });
  });
});

describe('searching SoundCloud', () => {
  it('finds songs with yt-dlp, keyed like their links', async () => {
    const { queue, resolve, search, store, user } = setup();
    resolve.mockResolvedValueOnce({
      sourceRef: 'Soundcloud:88335161',
      webpageUrl: 'https://soundcloud.com/eldjkb/get-lucky-original-version',
      title: 'Get Lucky [Original Version] - Daft Punk',
      artist: 'DJ KB',
      durationMs: 246_381,
      artworkUrl: null,
      isLive: false,
      previewOnly: false,
    });
    await queue.submitLink(user, 'https://soundcloud.com/eldjkb/get-lucky-original-version');

    const results = await queue.search(store.createUser('bob', 'hash-bob'), 'get lucky', 'soundcloud');
    expect(search).toHaveBeenCalledWith('get lucky', 12, 'soundcloud');
    expect(results.map((r) => [r.key, r.link, r.problem, r.inQueue])).toEqual([
      ['Soundcloud:30117384', 'https://soundcloud.com/someone/get-lucky-cover', null, null],
      ['Soundcloud:88335161', 'https://soundcloud.com/eldjkb/get-lucky-original-version', null, 'waiting'],
    ]);

    // YouTube's results for the same words are separate.
    expect((await queue.search(user, 'get lucky'))[0]!.key).toBe('Youtube:dQw4w9WgXcQ');
    expect(search).toHaveBeenCalledTimes(2);
  });

  it('refuses a song SoundCloud has only a preview of', async () => {
    const { queue, resolve, store, user } = setup();
    resolve.mockResolvedValueOnce({
      sourceRef: 'Soundcloud:254111945',
      webpageUrl: 'https://soundcloud.com/daftpunkofficialmusic/get-lucky',
      title: 'Get Lucky',
      artist: 'Daft Punk',
      durationMs: 30_000,
      artworkUrl: null,
      isLive: false,
      previewOnly: true,
    });
    await expect(queue.submitLink(user, 'https://soundcloud.com/daftpunkofficialmusic/get-lucky')).rejects.toThrow(
      'SoundCloud lets only its subscribers play this song in full, so it would be a 30-second preview.',
    );
    expect(store.listItems(['pending', 'queued'])).toEqual([]);
  });
});

describe('guests over the Internet', () => {
  const KNOWN_ONLY = 'works only for guests on the party’s Wi-Fi';

  it('add links only to sites yt-dlp knows, which it opens with their own extractors', async () => {
    const { queue, resolve, download, user } = setup();
    await expect(queue.submitLink(user, 'https://example.com/party-mix', { overInternet: true })).rejects.toThrow(KNOWN_ONLY);
    await expect(queue.submitLink(user, 'https://t.co/abcdef', { overInternet: true })).rejects.toThrow(KNOWN_ONLY);
    expect(resolve).not.toHaveBeenCalled();

    const { item } = await queue.addLink(user, 'https://www.youtube.com/watch?v=aaaaaaaaaaa', { overInternet: true });
    expect(resolve).toHaveBeenCalledWith('https://www.youtube.com/watch?v=aaaaaaaaaaa', 'known');
    expect(item.sites).toBe('known');
    await vi.waitFor(() => expect(download).toHaveBeenCalledWith(item.url, expect.any(String), 'known'));
  });

  it('still add files by their link', async () => {
    const { queue, user } = setup();
    const { item } = await queue.addLink(user, 'https://example.com/song.mp3', { overInternet: true });
    expect(item.sourceKind).toBe('direct');
  });

  it('can’t add again a song from a page only the Wi-Fi’s guests can add', async () => {
    const { store, queue, resolve, download, user } = setup();
    resolve.mockResolvedValueOnce({ ...song('eeeeeeeeeee'), sourceRef: 'Generic:page', webpageUrl: 'https://example.com/page' });
    const { item } = await queue.addLink(user, 'https://example.com/page');
    expect(resolve).toHaveBeenCalledWith('https://example.com/page', 'any');
    expect(item.sites).toBe('any');
    await vi.waitFor(() => expect(download).toHaveBeenCalledWith('https://example.com/page', expect.any(String), 'any'));

    store.updateItem(item.id, { status: 'played' });
    const bob = store.createUser('bob', 'hash-bob');
    await expect(queue.addAgain(bob, item.id, { overInternet: true })).rejects.toThrow(KNOWN_ONLY);
    resolve.mockResolvedValueOnce({ ...song('eeeeeeeeeee'), sourceRef: 'Generic:page', webpageUrl: 'https://example.com/page' });
    expect((await queue.addAgain(bob, item.id)).item.sites).toBe('any');
  });
});

describe('loudness', () => {
  /** Measures every file as -7 LUFS, a loud master: its gain to the party's -14 is -7 dB. */
  function measured() {
    const waiting: (() => void)[] = [];
    const measure = vi.fn((_path: string) => new Promise<Loudness>((resolve) => waiting.push(() => resolve({ integratedLufs: -7, truePeakDb: 0 }))));
    return { measure, finish: () => waiting.splice(0).forEach((f) => f()) };
  }

  it('is measured before a download is queued', async () => {
    const { measure, finish } = measured();
    const { store, queue, download, user } = setup(null, {}, (store) => new LoudnessGains(store, silent, measure));
    download.mockImplementationOnce(async (_url, outBase) => `${outBase}.webm`);
    const { item } = await queue.addLink(user, 'https://www.youtube.com/watch?v=aaaaaaaaaaa');
    await vi.waitFor(() => expect(measure).toHaveBeenCalledWith(expect.stringMatching(/item-\d+\.webm$/)));
    expect(store.getItem(item.id)!.status).toBe('pending');
    finish();
    await vi.waitFor(() => expect(store.getItem(item.id)).toMatchObject({ status: 'queued', gainDb: -7 }));
  });

  it('is measured before an upload is queued, and a song added again from it keeps its gain', async () => {
    const { measure, finish } = measured();
    const { store, queue, user, dir } = setup(null, {}, (store) => new LoudnessGains(store, silent, measure));
    const path = join(dir, 'upload.wav');
    writeFileSync(path, silentWav(2));
    const item = await queue.addUpload(user, path, 'Someone - Song.wav');
    expect(item).toMatchObject({ status: 'pending', gainDb: null });
    await vi.waitFor(() => expect(measure).toHaveBeenCalledWith(path));
    finish();
    await vi.waitFor(() => expect(store.getItem(item.id)).toMatchObject({ status: 'queued', gainDb: -7 }));

    store.updateItem(item.id, { status: 'played' });
    const bob = store.createUser('bob', 'hash-bob');
    const { item: again } = await queue.addAgain(bob, item.id);
    expect(again.gainDb).toBe(-7);
    await vi.waitFor(() => expect(store.getItem(again.id)!.status).toBe('queued'));
    expect(measure).toHaveBeenCalledTimes(1);
  });
});

describe('covers for files without one', () => {
  const FOUND = 'https://cdn-images.dzcdn.net/images/cover/abc/1000x1000-000000-80-0-0.jpg';

  /** CoverArt with a stand-in Deezer that finds songs by "Known" artists, and a stand-in drawing. */
  function covers() {
    const lookup = vi.fn(async (song: CoverTarget) => (song.artist === 'Known' ? FOUND : null));
    const draw = vi.fn(async (_audio: string, out: string, _seed: string) => writeFileSync(out, 'jpeg'));
    return { lookup, draw, factory: (dir: string) => new CoverArt(dir, silent, lookup, draw) };
  }

  let uploads = 0;
  async function upload(queue: QueueService, user: User, dir: string, name: string) {
    const path = join(dir, `upload-${++uploads}.wav`);
    writeFileSync(path, silentWav(2));
    return { path, item: await queue.addUpload(user, path, name) };
  }

  it('gives an upload the release’s cover from Deezer, by the artist and title in its name', async () => {
    const { lookup, draw, factory } = covers();
    const { store, queue, user, dir } = setup(null, {}, undefined, factory);
    const { item } = await upload(queue, user, dir, 'Known - Hit.wav');
    expect(item).toMatchObject({ status: 'pending', artworkUrl: null });
    await vi.waitFor(() => expect(store.getItem(item.id)).toMatchObject({ status: 'queued', artworkUrl: FOUND }));
    expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ title: 'Hit', artist: 'Known' }));
    expect(draw).not.toHaveBeenCalled();
  });

  it('draws one from the file when Deezer doesn’t know the song, and a copy added again gets its own', async () => {
    const { draw, factory } = covers();
    const { store, queue, user, dir } = setup(null, {}, undefined, factory);
    const { path, item } = await upload(queue, user, dir, 'Party Band - Our Song.wav');
    const stem = basename(path, '.wav');
    await vi.waitFor(() => expect(store.getItem(item.id)).toMatchObject({ status: 'queued', artworkUrl: `/art/${stem}-spectrum.jpg` }));
    expect(draw).toHaveBeenCalledWith(path, join(dir, `${stem}-spectrum.jpg`), item.sourceRef);

    // The first copy's picture is deleted with its file, so the copy can't share it.
    store.updateItem(item.id, { status: 'played' });
    const { item: again } = await queue.addAgain(store.createUser('bob', 'hash-bob'), item.id);
    expect(again.artworkUrl).toBeNull();
    await vi.waitFor(() => expect(store.getItem(again.id)!.status).toBe('queued'));
    const copy = basename(store.getItem(again.id)!.filePath!, '.wav');
    expect(store.getItem(again.id)!.artworkUrl).toBe(`/art/${copy}-spectrum.jpg`);
    expect(draw).toHaveBeenLastCalledWith(expect.any(String), join(dir, `${copy}-spectrum.jpg`), item.sourceRef);
  });

  it('lets a copy added again keep a cover found online, without looking again', async () => {
    const { lookup, factory } = covers();
    const { store, queue, user, dir } = setup(null, {}, undefined, factory);
    const { item } = await upload(queue, user, dir, 'Known - Hit.wav');
    await vi.waitFor(() => expect(store.getItem(item.id)!.status).toBe('queued'));
    store.updateItem(item.id, { status: 'played' });
    const { item: again } = await queue.addAgain(store.createUser('bob', 'hash-bob'), item.id);
    expect(again.artworkUrl).toBe(FOUND);
    await vi.waitFor(() => expect(store.getItem(again.id)!.status).toBe('queued'));
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('gives a file link one too', async () => {
    const { lookup, factory } = covers();
    const { store, queue, user } = setup(null, {}, undefined, factory);
    fileDownload.mockImplementationOnce(async (_url, path) => writeFileSync(path, silentWav(2)));
    const { item } = await queue.addLink(user, 'https://example.com/Known%20-%20Hit.wav');
    await vi.waitFor(() => expect(store.getItem(item.id)).toMatchObject({ status: 'queued', artworkUrl: FOUND }));
    expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ title: 'Hit', artist: 'Known' }));
  });

  it('plays an upload without one when neither works', async () => {
    const lookup = vi.fn(async () => {
      throw new Error('offline');
    });
    const draw = vi.fn(async () => {
      throw new Error('ffmpeg exited with 1');
    });
    const { store, queue, user, dir } = setup(null, {}, undefined, (d) => new CoverArt(d, silent, lookup, draw));
    const { item } = await upload(queue, user, dir, 'Known - Hit.wav');
    await vi.waitFor(() => expect(store.getItem(item.id)).toMatchObject({ status: 'queued', artworkUrl: null }));
  });
});

/** Two seconds of 16-bit mono silence as a WAV file, enough to pass as an upload. */
function silentWav(seconds: number): Buffer {
  const bytes = 44_100 * 2 * seconds;
  const out = Buffer.alloc(44 + bytes);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + bytes, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(44_100, 24);
  out.writeUInt32LE(88_200, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(bytes, 40);
  return out;
}
