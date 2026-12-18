import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PlayKind, SourceHealth } from '@badger/shared';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config.ts';
import { openDb } from '../db/db.ts';
import { Store, type NewQueueItem, type QueueItem, type User } from '../db/store.ts';
import type { YtDlp } from '../media/ytdlp.ts';
import { Party } from '../party.ts';
import { QueueService } from '../queue/queue-service.ts';
import { SourceMonitor, type HealthSource } from '../sources.ts';
import { playersByKind, type AdapterEvents, type PlayerAdapter, type PlayerKind, type Players, type ProgressEvent } from './adapters/types.ts';
import { PlaybackController } from './controller.ts';
import { chooseFiller, FillerPicker } from './filler.ts';
import type { NowPlaying, NowPlayingMemory } from './now-playing.ts';

class FakeAdapter extends EventEmitter<AdapterEvents> implements PlayerAdapter {
  played: number[] = [];
  stopped = 0;
  resumed = 0;
  failIds = new Set<number>();
  /** Songs this player still has after a restart, and where it is in them. */
  adoptable = new Map<number, Omit<ProgressEvent, 'itemId'>>();
  adopted: number[] = [];
  constructor(readonly kind: PlayerKind) {
    super();
  }
  async health(): Promise<SourceHealth> {
    return { id: 'file', label: 'fake', ok: true, detail: '', incognito: 'unsupported' };
  }
  async play(item: QueueItem) {
    if (this.failIds.has(item.id)) throw new Error('cannot play');
    this.played.push(item.id);
  }
  async pause() {}
  async resume() {
    this.resumed++;
  }
  async adopt(item: QueueItem) {
    this.adopted.push(item.id);
    const progress = this.adoptable.get(item.id);
    return progress ? { itemId: item.id, ...progress } : null;
  }
  async stop() {
    this.stopped++;
  }
  async dispose() {}
  end(itemId: number) {
    this.emit('ended', { itemId });
  }
}

const silent = { info() {}, warn() {}, error() {} };
/** Lets queued playback work run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** What a previous run wrote down, kept in memory. */
function rememberer() {
  let saved: NowPlaying | null = null;
  return {
    read: () => saved,
    write: (np: NowPlaying) => {
      saved = np;
    },
    get saved() {
      return saved;
    },
    /** As a run that stopped just now left it. */
    set(np: Partial<NowPlaying>) {
      saved = { itemId: null, player: null, filler: false, hostPaused: false, mayFill: true, at: Date.now(), ...np };
    },
  };
}

function setup(route?: (adapters: Map<PlayKind, PlayerAdapter>) => Players, health: HealthSource[] = [], memory: NowPlayingMemory | null = null) {
  const store = new Store(openDb(':memory:'));
  const ytdlp = { search: async () => [], version: async () => '1' } as unknown as YtDlp;
  const sources = new SourceMonitor(ytdlp, health);
  const dataDir = mkdtempSync(join(tmpdir(), 'audiobadger-test-'));
  const config = { mediaDir: dataDir, uploadsDir: dataDir, port: 0 } as AppConfig;
  const queue = new QueueService(store, config, ytdlp, sources, silent);
  const file = new FakeAdapter('file');
  const tidal = new FakeAdapter('tidal');
  const spotify = new FakeAdapter('spotify');
  const adapters = new Map<PlayKind, PlayerAdapter>([
    ['file', file],
    ['tidal', tidal],
    ['spotify', spotify],
  ]);
  // Songs from earlier: every file exists unless listed in `missing`; `random: 0` picks the oldest.
  const missing = new Set<string>();
  const unavailable = new Set<PlayKind>();
  const fillers = new FillerPicker(store, {
    canPlay: (kind) => !unavailable.has(kind),
    fileExists: (path) => !missing.has(path),
    random: () => 0,
  });
  const playback = new PlaybackController(store, route ? route(adapters) : playersByKind(adapters), queue, silent, fillers, memory);
  const party = new Party(store, queue, playback, sources, {
    status: () => ({ port: 80, error: null, override: false }),
  });

  let t = 1000;
  const users = new Map<string, User>();
  const user = (name: string) => {
    if (!users.has(name)) users.set(name, store.createUser(name, `hash-${name}`));
    return users.get(name)!;
  };
  const add = (name: string, title: string, extra: Partial<NewQueueItem> = {}) =>
    store.insertItem({
      userId: user(name).id,
      sourceKind: 'upload',
      sourceRef: `ref-${title}`,
      url: null,
      playKind: 'file',
      playRef: null,
      filePath: `/tmp/${title}.mp3`,
      title,
      artist: null,
      artworkUrl: null,
      durationMs: 180_000,
      status: 'queued',
      addedAt: t++,
      ...extra,
    });
  /** A song that already played, ending at `endedAt`. */
  const played = (name: string, title: string, endedAt: number, extra: Partial<QueueItem> = {}) =>
    store.updateItem(add(name, title).id, { status: 'played', startedAt: endedAt - 180_000, endedAt, ...extra });
  return { store, queue, playback, party, sources, file, tidal, spotify, user, add, played, missing, unavailable };
}

describe('PlaybackController', () => {
  it('plays songs round-robin between users and advances when a song ends', async () => {
    const { store, playback, file, add } = setup();
    const a1 = add('alice', 'a1');
    const a2 = add('alice', 'a2');
    const b1 = add('bob', 'b1');
    playback.init();

    await vi.waitFor(() => expect(file.played).toEqual([a1.id]));
    file.end(a1.id);
    // Bob never had a song played, so his song beats Alice's second one.
    await vi.waitFor(() => expect(file.played).toEqual([a1.id, b1.id]));
    file.end(b1.id);
    await vi.waitFor(() => expect(file.played).toEqual([a1.id, b1.id, a2.id]));
    file.end(a2.id);
    await vi.waitFor(() => expect(playback.state).toBe('idle'));
    expect(store.getItem(a1.id)?.status).toBe('played');
    expect(store.getItem(a2.id)?.status).toBe('played');
  });

  it('lets votes jump the queue', async () => {
    const { store, playback, file, add, user } = setup();
    const first = add('alice', 'first');
    add('bob', 'b1');
    const c1 = add('carol', 'c1');
    playback.init();
    await vi.waitFor(() => expect(file.played).toEqual([first.id]));
    store.setVote('votes', c1.id, user('dave').id, true);
    file.end(first.id);
    await vi.waitFor(() => expect(file.played[1]).toBe(c1.id));
  });

  it('skips when enough guests vote to skip', async () => {
    const { store, playback, party, file, add, user } = setup();
    const a1 = add('alice', 'a1');
    const b1 = add('bob', 'b1');
    user('carol');
    user('dave');
    playback.init();
    await vi.waitFor(() => expect(file.played).toEqual([a1.id]));

    // 4 active users, ratio 0.5 → 2 votes needed.
    await party.skipVote(user('carol'), true);
    expect(store.getItem(a1.id)?.status).toBe('playing');
    await party.skipVote(user('dave'), true);
    await vi.waitFor(() => expect(file.played).toEqual([a1.id, b1.id]));
    expect(store.getItem(a1.id)?.status).toBe('skipped');
  });

  it('lets the adder skip their own song immediately', async () => {
    const { store, playback, party, file, add, user } = setup();
    const a1 = add('alice', 'a1');
    user('bob');
    user('carol');
    playback.init();
    await vi.waitFor(() => expect(file.played).toEqual([a1.id]));
    await party.skipVote(user('alice'), true);
    expect(store.getItem(a1.id)?.status).toBe('skipped');
  });

  it('falls back to YouTube when the TIDAL app cannot play, and moves on', async () => {
    const { store, playback, file, tidal, add } = setup();
    const t1 = add('alice', 't1', { sourceKind: 'tidal', playKind: 'tidal', playRef: '123', filePath: null });
    const b1 = add('bob', 'b1');
    tidal.failIds.add(t1.id);
    playback.init();

    await vi.waitFor(() => expect(file.played).toEqual([b1.id]));
    const fallen = store.getItem(t1.id)!;
    expect(fallen.fallback).toBe('youtube');
    // The fake yt-dlp finds nothing, so the item ends up failed with a reason.
    await vi.waitFor(() => expect(store.getItem(t1.id)?.status).toBe('failed'));
    expect(store.getItem(t1.id)?.error).toMatch(/No YouTube match/);
    // A failed attempt must not count as "played" for the tie-break.
    expect(store.getItem(t1.id)?.startedAt).toBeNull();
  });

  it('finds a song from Roon on YouTube when Roon is off by its turn', async () => {
    const { store, playback, add } = setup();
    const r1 = add('alice', 'r1', { sourceKind: 'roon', playKind: 'roon', playRef: 'roon:|r1', filePath: null });
    playback.init();
    await vi.waitFor(() => expect(store.getItem(r1.id)?.fallback).toBe('youtube'));
    await vi.waitFor(() => expect(store.getItem(r1.id)?.error).toMatch(/No YouTube match/));
  });

  it('offers searching where it works, best first', async () => {
    const health = (id: SourceHealth['id'], ok: boolean): HealthSource => ({
      health: async () => ({ id, label: id, ok, detail: '', incognito: 'unknown' }),
    });
    const { party, sources } = setup(undefined, [health('tidal-search', true), health('roon', true)]);
    await sources.refresh();
    expect(party.searchSources()).toEqual(['roon', 'tidal', 'youtube', 'soundcloud']);

    const off = setup(undefined, [health('tidal-search', false)]);
    await off.sources.refresh();
    expect(off.party.searchSources()).toEqual(['youtube', 'soundcloud']);
  });

  it('stops the previous adapter when switching players', async () => {
    const { playback, file, tidal, add } = setup();
    const t1 = add('alice', 't1', { sourceKind: 'tidal', playKind: 'tidal', playRef: '1', filePath: null });
    const b1 = add('bob', 'b1');
    playback.init();
    await vi.waitFor(() => expect(tidal.played).toEqual([t1.id]));
    tidal.end(t1.id);
    await vi.waitFor(() => expect(file.played).toEqual([b1.id]));
    expect(tidal.stopped).toBeGreaterThan(0);
  });

  it('shows notices from the player while a song starts (a Spotify ad) until cleared', async () => {
    const { playback, spotify, add } = setup();
    add('alice', 's1', { sourceKind: 'spotify', playKind: 'spotify', playRef: 'abc', filePath: null });
    let adOver!: () => void;
    spotify.play = async (item) => {
      spotify.emit('notice', { itemId: item.id, message: 'Ad playing' });
      await new Promise<void>((r) => (adOver = r));
      spotify.emit('notice', { itemId: item.id, message: null });
    };
    playback.init();
    await vi.waitFor(() => expect(playback.alert).toBe('Ad playing'));
    expect(playback.state).toBe('starting');
    adOver();
    await vi.waitFor(() => expect(playback.state).toBe('playing'));
    expect(playback.alert).toBeNull();
  });

  it('shows what’s going on while a song starts (copying it to Roon), on the TV too', async () => {
    const { playback, party, file, add } = setup();
    add('alice', 'a1');
    let copied!: () => void;
    file.play = async (item) => {
      file.emit('status', { itemId: item.id, message: 'Copying the song to Roon… 40%' });
      await new Promise<void>((r) => (copied = r));
    };
    const starting = () => party.forUser(party.buildBase(), null).nowPlaying?.starting;
    playback.init();
    await vi.waitFor(() => expect(playback.status).toBe('Copying the song to Roon… 40%'));
    expect(starting()).toBe('Copying the song to Roon… 40%');
    copied();
    await vi.waitFor(() => expect(playback.state).toBe('playing'));
    expect(playback.status).toBeNull();
    expect(starting()).toBeNull();
  });

  it('removing the playing song advances to the next', async () => {
    const { store, playback, party, file, add, user } = setup();
    const a1 = add('alice', 'a1');
    const b1 = add('bob', 'b1');
    playback.init();
    await vi.waitFor(() => expect(file.played).toEqual([a1.id]));
    await party.removeItem(user('alice'), a1.id);
    await vi.waitFor(() => expect(file.played).toEqual([a1.id, b1.id]));
    expect(store.getItem(a1.id)?.status).toBe('removed');
    await expect(party.removeItem(user('alice'), b1.id)).rejects.toThrow(/only remove your own/);
  });

  it('ignores stale events from songs that are no longer playing', async () => {
    const { playback, file, add } = setup();
    const a1 = add('alice', 'a1');
    const b1 = add('bob', 'b1');
    playback.init();
    await vi.waitFor(() => expect(file.played).toEqual([a1.id]));
    await playback.skip();
    await vi.waitFor(() => expect(file.played).toEqual([a1.id, b1.id]));
    file.end(a1.id); // late "ended" for the skipped song
    await new Promise((r) => setTimeout(r, 20));
    expect(playback.current?.id).toBe(b1.id);
  });

  it('doesn’t let a failing song’s late error end the song after it', async () => {
    const { store, playback, file, add } = setup();
    const a1 = add('alice', 'a1');
    const b1 = add('bob', 'b1');
    // Like mpv with a broken file: it reports an error for the song, and its start fails too.
    file.play = async (item) => {
      if (item.id === a1.id) {
        file.emit('error', { itemId: a1.id, error: new Error('broken file') });
        throw new Error('mpv could not play the file');
      }
      file.played.push(item.id);
    };
    playback.init();
    await vi.waitFor(() => expect(file.played).toEqual([b1.id]));
    await settle();
    expect(playback.current?.id).toBe(b1.id);
    expect(playback.state).toBe('playing');
    expect(store.getItem(a1.id)?.status).toBe('failed');
    expect(store.getItem(b1.id)?.status).toBe('playing');
  });

  it('skips a song that is still starting at once, without waiting for its player', async () => {
    const { store, playback, party, file, add, user } = setup();
    const a1 = add('alice', 'a1');
    const b1 = add('bob', 'b1');
    const c1 = add('carol', 'c1');
    // a1 takes forever to start (an hour-long song copied to Roon, say), and so does b1.
    const slow = new Set([a1.id, b1.id]);
    file.play = async (item) => {
      if (slow.has(item.id)) await new Promise(() => {});
      file.played.push(item.id);
    };
    playback.init();
    await vi.waitFor(() => expect(playback.state).toBe('starting'));
    expect(playback.current?.id).toBe(a1.id);

    // The host skips; the request is answered although the next song is still starting.
    await playback.skip();
    await vi.waitFor(() => expect(playback.current?.id).toBe(b1.id));
    expect(store.getItem(a1.id)?.status).toBe('skipped');

    // Its adder removes the next one while it starts.
    await party.removeItem(user('bob'), b1.id);
    await vi.waitFor(() => expect(file.played).toEqual([c1.id]));
    expect(store.getItem(b1.id)?.status).toBe('removed');
    expect(playback.state).toBe('playing');
  });

  it('doesn’t mistake its own pause for one in the player', async () => {
    const { playback, file, add } = setup();
    const a1 = add('alice', 'a1');
    playback.init();
    await vi.waitFor(() => expect(playback.state).toBe('playing'));
    // The player reports the pause before its pause command has returned.
    file.pause = async () => {
      file.emit('progress', { itemId: a1.id, positionMs: 1000, durationMs: 180_000, playing: false });
    };
    await playback.pause();
    expect(playback.state).toBe('paused');
    expect(playback.alert).toBeNull();
    // A report from before the pause, arriving after it, doesn't start the song again.
    file.emit('progress', { itemId: a1.id, positionMs: 900, durationMs: 180_000, playing: true });
    expect(playback.state).toBe('paused');
    expect(playback.isHostPaused).toBe(true);
  });

  it('does not count votes for your own song', async () => {
    const { queue, add, user } = setup();
    const a1 = add('alice', 'a1');
    expect(() => queue.vote(user('alice'), a1.id, true)).toThrow(/own song/);
    queue.vote(user('bob'), a1.id, true);
  });
});

describe('songs from earlier', () => {
  it('plays them when the queue is empty, without changing their history', async () => {
    const { store, playback, party, file, played } = setup();
    const p1 = played('alice', 'p1', 1000);
    const p2 = played('bob', 'p2', 2000);
    store.updateSettings({ fillWithPastSongs: true });
    const history = [store.getItem(p1.id), store.getItem(p2.id)];
    const fairness = store.lastPlayedAtByUser();
    playback.init();
    await settle();
    // The app just started, so nothing yet. The host presses Play.
    expect(file.played).toEqual([]);
    await playback.resume();

    // The one heard longest ago comes first, then the other, then round again.
    await vi.waitFor(() => expect(file.played).toEqual([p1.id]));
    expect(playback.filler).toBe(true);
    expect(party.forUser(party.buildBase(), null).nowPlaying?.filler).toBe(true);
    file.end(p1.id);
    await vi.waitFor(() => expect(file.played).toEqual([p1.id, p2.id]));
    file.end(p2.id);
    await vi.waitFor(() => expect(file.played).toEqual([p1.id, p2.id, p1.id]));

    expect([store.getItem(p1.id), store.getItem(p2.id)]).toEqual(history);
    expect(store.lastPlayedAtByUser()).toEqual(fairness);
  });

  it('lets anyone skip one right away, without votes', async () => {
    const { store, playback, party, file, played, user } = setup();
    const p1 = played('alice', 'p1', 1000);
    const p2 = played('bob', 'p2', 2000);
    // A vote from when p1 first played doesn't count now.
    store.setVote('skip_votes', p1.id, user('bob').id, true);
    user('carol');
    user('dave');
    store.updateSettings({ fillWithPastSongs: true });
    const history = store.getItem(p1.id);
    playback.init();
    await playback.resume();
    await vi.waitFor(() => expect(file.played).toEqual([p1.id]));

    const forCarol = party.forUser(party.buildBase(), user('carol')).nowPlaying;
    expect(forCarol).toMatchObject({ filler: true, canSkipNow: true, skipVotes: 0, skipVotedByMe: false });
    await party.skipVote(user('carol'), true);
    await vi.waitFor(() => expect(file.played).toEqual([p1.id, p2.id]));
    expect(store.getItem(p1.id)).toEqual(history);
  });

  it('waits for the queue to run out after the app starts', async () => {
    const { store, queue, playback, file, played, add } = setup();
    const p1 = played('alice', 'p1', 1000);
    store.updateSettings({ fillWithPastSongs: true });
    playback.init();
    await settle();
    expect(file.played).toEqual([]);
    expect(playback.state).toBe('idle');

    const b1 = add('bob', 'b1');
    queue.emit('changed');
    await vi.waitFor(() => expect(file.played).toEqual([b1.id]));
    expect(playback.filler).toBe(false);
    file.end(b1.id);
    await vi.waitFor(() => expect(file.played).toEqual([b1.id, p1.id]));
    expect(playback.filler).toBe(true);
  });

  it('stops for a guest’s song as soon as it is ready', async () => {
    const { store, queue, playback, file, played, add } = setup();
    const p1 = played('alice', 'p1', 1000);
    store.updateSettings({ fillWithPastSongs: true });
    playback.init();
    await playback.resume();
    await vi.waitFor(() => expect(file.played).toEqual([p1.id]));

    // Still downloading: the song from earlier keeps playing.
    const b1 = add('bob', 'b1', { status: 'pending', filePath: null });
    queue.emit('changed');
    await settle();
    expect(file.played).toEqual([p1.id]);
    expect(playback.filler).toBe(true);

    store.updateItem(b1.id, { status: 'queued', filePath: '/tmp/b1.mp3' });
    queue.emit('changed');
    await vi.waitFor(() => expect(file.played).toEqual([p1.id, b1.id]));
    expect(playback.filler).toBe(false);
    expect(file.stopped).toBeGreaterThan(0);
    expect(store.getItem(p1.id)?.status).toBe('played');
    expect(store.getItem(b1.id)?.status).toBe('playing');
  });

  it('plays a song added while paused when the host resumes', async () => {
    const { store, queue, playback, file, played, add } = setup();
    const p1 = played('alice', 'p1', 1000);
    store.updateSettings({ fillWithPastSongs: true });
    playback.init();
    await playback.resume();
    await vi.waitFor(() => expect(file.played).toEqual([p1.id]));
    await playback.pause();
    const b1 = add('bob', 'b1');
    queue.emit('changed');
    await settle();
    expect(file.played).toEqual([p1.id]);
    await playback.resume();
    await vi.waitFor(() => expect(file.played).toEqual([p1.id, b1.id]));
  });

  it('only uses songs that played to the end and can still play', async () => {
    const { store, playback, file, played, user, missing, unavailable } = setup();
    played('alice', 'skipped', 100, { status: 'skipped' });
    played('mallory', 'banned', 200);
    store.setBanned(user('mallory').id, true);
    const gone = played('bob', 'gone', 300);
    missing.add(gone.filePath!);
    played('carol', 'spotify', 400, { playKind: 'spotify', playRef: 'abc', filePath: null });
    unavailable.add('spotify');
    const ok = played('dave', 'ok', 500);
    store.updateSettings({ fillWithPastSongs: true });
    playback.init();
    await playback.resume();
    await vi.waitFor(() => expect(file.played).toEqual([ok.id]));
  });

  it('moves on from one that fails to play, without marking it failed', async () => {
    const { store, playback, file, played } = setup();
    const p1 = played('alice', 'p1', 1000);
    const p2 = played('bob', 'p2', 2000);
    file.failIds.add(p1.id);
    store.updateSettings({ fillWithPastSongs: true });
    playback.init();
    await playback.resume();
    await vi.waitFor(() => expect(file.played).toEqual([p2.id]));
    expect(store.getItem(p1.id)?.status).toBe('played');
  });

  it('keeps the files of songs that played while it is on', async () => {
    const { store, queue, played } = setup();
    const dir = mkdtempSync(join(tmpdir(), 'badger-cleanup-'));
    const file = (name: string) => {
      const path = join(dir, name);
      writeFileSync(path, 'audio');
      return path;
    };
    const kept = played('alice', 'kept', 1000, { filePath: file('kept.mp3') });
    const skipped = played('bob', 'skipped', 1000, { status: 'skipped', filePath: file('skipped.mp3') });
    store.updateSettings({ fillWithPastSongs: true });
    await queue.cleanupFiles(0);
    expect(existsSync(kept.filePath!)).toBe(true);
    expect(existsSync(skipped.filePath!)).toBe(false);

    store.updateSettings({ fillWithPastSongs: false });
    await queue.cleanupFiles(0);
    expect(existsSync(kept.filePath!)).toBe(false);
    expect(store.getItem(kept.id)?.filePath).toBeNull();
  });

  it('goes quiet when the setting is turned off, and starts when it is turned on', async () => {
    const { store, queue, playback, party, file, played, add } = setup();
    const p1 = played('alice', 'p1', 1000);
    playback.init();
    const b1 = add('bob', 'b1');
    queue.emit('changed');
    await vi.waitFor(() => expect(file.played).toEqual([b1.id]));
    file.end(b1.id);
    await vi.waitFor(() => expect(playback.state).toBe('idle'));
    expect(file.played).toEqual([b1.id]);

    // The queue ran out while it was off.
    party.updateSettings({ fillWithPastSongs: true });
    await vi.waitFor(() => expect(file.played).toEqual([b1.id, p1.id]));
    party.updateSettings({ fillWithPastSongs: false });
    await vi.waitFor(() => expect(playback.state).toBe('idle'));
    expect(playback.filler).toBe(false);
    expect(file.stopped).toBeGreaterThan(0);
    expect(store.getItem(p1.id)?.status).toBe('played');
  });
});

describe('after a restart', () => {
  it('carries on with the song that was playing, if its player still plays it', async () => {
    const memory = rememberer();
    const { store, playback, file, tidal, add } = setup(undefined, [], memory);
    const song = add('alice', 'song', { playKind: 'tidal', playRef: '42' });
    store.updateItem(song.id, { status: 'playing', startedAt: 1 });
    const next = add('bob', 'next');
    memory.set({ itemId: song.id, player: 'tidal' });
    tidal.adoptable.set(song.id, { positionMs: 61_000, durationMs: 200_000, playing: true });
    playback.init();

    await vi.waitFor(() => expect(playback.current?.id).toBe(song.id));
    await settle();
    expect(playback.state).toBe('playing');
    expect(playback.estimatedPosition()).toBeGreaterThanOrEqual(61_000);
    expect(playback.durationMs).toBe(200_000);
    expect([...file.played, ...tidal.played]).toEqual([]);
    expect(store.getItem(song.id)?.status).toBe('playing');

    tidal.end(song.id);
    await vi.waitFor(() => expect(file.played).toEqual([next.id]));
    expect(store.getItem(song.id)?.status).toBe('played');
  });

  it('counts it as played and stops its player when the player has moved on', async () => {
    const memory = rememberer();
    const { store, playback, file, tidal, add } = setup(undefined, [], memory);
    const song = add('alice', 'song', { playKind: 'tidal', playRef: '42' });
    store.updateItem(song.id, { status: 'playing', startedAt: 1 });
    const next = add('bob', 'next');
    memory.set({ itemId: song.id, player: 'tidal' });
    playback.init();

    await vi.waitFor(() => expect(file.played).toEqual([next.id]));
    expect(tidal.adopted).toEqual([song.id]);
    // TIDAL may have gone on to the album's next song.
    expect(tidal.stopped).toBe(1);
    expect(store.getItem(song.id)?.status).toBe('played');
  });

  it('starts afresh when AudioBadger was off for long', async () => {
    const memory = rememberer();
    const { store, playback, file, tidal, add, played } = setup(undefined, [], memory);
    played('carol', 'old', 500);
    const song = add('alice', 'song', { playKind: 'tidal', playRef: '42' });
    store.updateItem(song.id, { status: 'playing', startedAt: 1 });
    memory.set({ itemId: song.id, player: 'tidal', hostPaused: true, at: Date.now() - 11 * 60_000 });
    tidal.adoptable.set(song.id, { positionMs: 1000, durationMs: 200_000, playing: false });
    playback.init();
    await settle();

    expect(tidal.adopted).toEqual([]);
    expect(store.getItem(song.id)?.status).toBe('played');
    expect(playback.isHostPaused).toBe(false);
    // As on any start: songs from earlier wait for the queue to run out.
    expect(playback.state).toBe('idle');
    const next = add('bob', 'next');
    playback.kick();
    await vi.waitFor(() => expect(file.played).toEqual([next.id]));
  });

  it('keeps the host’s pause', async () => {
    const memory = rememberer();
    const { store, playback, file, add } = setup(undefined, [], memory);
    const song = add('alice', 'song');
    store.updateItem(song.id, { status: 'playing', startedAt: 1 });
    add('bob', 'next');
    memory.set({ itemId: song.id, player: 'file', hostPaused: true });
    file.adoptable.set(song.id, { positionMs: 30_000, durationMs: 180_000, playing: false });
    playback.init();

    await vi.waitFor(() => expect(playback.current?.id).toBe(song.id));
    await settle();
    expect(playback.state).toBe('paused');
    expect(playback.isHostPaused).toBe(true);
    expect(playback.alert).toBeNull();
    expect(file.played).toEqual([]);

    await playback.resume();
    expect(file.resumed).toBe(1);
    expect(playback.state).toBe('playing');
  });

  it('says so when the song was paused in its player meanwhile', async () => {
    const memory = rememberer();
    const { store, playback, spotify, add } = setup(undefined, [], memory);
    const song = add('alice', 'song', { playKind: 'spotify', playRef: 'abc' });
    store.updateItem(song.id, { status: 'playing', startedAt: 1 });
    memory.set({ itemId: song.id, player: 'spotify' });
    spotify.adoptable.set(song.id, { positionMs: 30_000, durationMs: 180_000, playing: false });
    playback.init();

    await vi.waitFor(() => expect(playback.state).toBe('paused'));
    expect(playback.alert).toBe('Paused outside AudioBadger (in the Spotify app).');
  });

  it('carries on with a song from earlier as one, and lets a guest’s song take over', async () => {
    const memory = rememberer();
    const { store, playback, file, add, played } = setup(undefined, [], memory);
    const old = played('alice', 'old', 500);
    memory.set({ itemId: old.id, player: 'file', filler: true });
    file.adoptable.set(old.id, { positionMs: 10_000, durationMs: 180_000, playing: true });
    playback.init();

    await vi.waitFor(() => expect(playback.current?.id).toBe(old.id));
    expect(playback.filler).toBe(true);
    expect(store.getItem(old.id)).toMatchObject({ status: 'played', endedAt: 500 });

    const next = add('bob', 'next');
    playback.kick();
    await vi.waitFor(() => expect(file.played).toEqual([next.id]));
  });

  it('lets songs from earlier fill a silence, as they did before it', async () => {
    const memory = rememberer();
    const { store, playback, file, played } = setup(undefined, [], memory);
    const old = played('alice', 'old', 500);
    store.updateSettings({ fillWithPastSongs: true });
    memory.set({ mayFill: true });
    playback.init();
    await vi.waitFor(() => expect(file.played).toEqual([old.id]));
    expect(playback.filler).toBe(true);
  });

  it('writes down what plays', async () => {
    const memory = rememberer();
    const { playback, add } = setup(undefined, [], memory);
    const a1 = add('alice', 'a1');
    playback.init();
    await vi.waitFor(() => expect(memory.saved).toMatchObject({ itemId: a1.id, player: 'file', filler: false, hostPaused: false, mayFill: true }));

    await playback.pause();
    expect(memory.saved).toMatchObject({ itemId: a1.id, hostPaused: true });
    const before = memory.saved!.at;
    await new Promise((r) => setTimeout(r, 5));
    await playback.dispose();
    expect(memory.saved!.at).toBeGreaterThan(before);
  });
});

describe('erasing the history', () => {
  it('forgets the songs that are done and deletes their files; what plays and waits stays', async () => {
    const { store, queue, playback, party, file, played, add, user } = setup();
    const dir = mkdtempSync(join(tmpdir(), 'audiobadger-erase-'));
    const path = (name: string) => {
      const p = join(dir, name);
      writeFileSync(p, 'audio');
      return p;
    };
    const done = played('alice', 'done', 1000, { filePath: path('done.mp3') });
    const skipped = played('bob', 'skipped', 2000, { status: 'skipped', filePath: path('skipped.mp3') });
    const failed = add('bob', 'failed', { status: 'failed', filePath: null });
    store.setVote('votes', done.id, user('bob').id, true);
    const playing = add('carol', 'playing', { filePath: path('playing.mp3') });
    playback.init();
    await vi.waitFor(() => expect(file.played).toEqual([playing.id]));
    const waiting = add('dave', 'waiting', { filePath: path('waiting.mp3') });
    const downloading = add('erin', 'downloading', { status: 'pending', filePath: null });
    queue.emit('changed');
    expect(store.countFinishedItems()).toBe(3);

    expect(await party.eraseHistory()).toBe(3);
    for (const item of [done, skipped, failed]) expect(store.getItem(item.id)).toBeUndefined();
    expect(existsSync(done.filePath!)).toBe(false);
    expect(existsSync(skipped.filePath!)).toBe(false);
    expect(store.voters('votes', [done.id]).get(done.id)?.size).toBe(0);
    expect(store.countFinishedItems()).toBe(0);

    expect(store.getItem(playing.id)?.status).toBe('playing');
    expect(store.getItem(waiting.id)?.status).toBe('queued');
    expect(store.getItem(downloading.id)?.status).toBe('pending');
    expect(existsSync(playing.filePath!)).toBe(true);
    expect(existsSync(waiting.filePath!)).toBe(true);
    expect(playback.current?.id).toBe(playing.id);
  });

  it('stops a song from earlier, and none come back', async () => {
    const { store, playback, party, file, played } = setup();
    const p1 = played('alice', 'p1', 1000);
    store.updateSettings({ fillWithPastSongs: true });
    playback.init();
    await playback.resume();
    await vi.waitFor(() => expect(file.played).toEqual([p1.id]));

    await party.eraseHistory();
    expect(playback.state).toBe('idle');
    expect(playback.filler).toBe(false);
    expect(file.stopped).toBeGreaterThan(0);
    await playback.resume();
    await settle();
    expect(file.played).toEqual([p1.id]);
    expect(playback.state).toBe('idle');
  });
});

describe('songs in the history', () => {
  /** A file in a fresh temporary folder. */
  const tempFile = (name: string) => {
    const path = join(mkdtempSync(join(tmpdir(), 'audiobadger-history-')), name);
    writeFileSync(path, 'audio');
    return path;
  };

  it('adds a linked song again through its link, as the adding guest’s pick', async () => {
    const { queue, played, user } = setup();
    const p1 = played('alice', 'p1', 1000, { sourceKind: 'spotify', url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC' });
    const addLink = vi.spyOn(queue, 'addLink').mockResolvedValue({ item: p1, duplicate: false, voted: false });
    await queue.addAgain(user('bob'), p1.id);
    expect(addLink).toHaveBeenCalledWith(user('bob'), p1.url, {});
  });

  it('adds an upload again from a copy of its file, as the same song', async () => {
    const { store, queue, played, user } = setup();
    const p1 = played('alice', 'p1', 1000, { sourceKind: 'upload', sourceRef: 'upload:p1.mp3', url: null, filePath: tempFile('p1.mp3') });
    const { item, duplicate } = await queue.addAgain(user('bob'), p1.id);
    expect(duplicate).toBe(false);
    // It waits while its cover and loudness are made, as a first upload does.
    expect(item).toMatchObject({ userId: user('bob').id, sourceRef: p1.sourceRef, title: 'p1', status: 'pending' });
    await vi.waitFor(() => expect(store.getItem(item.id)?.status).toBe('queued'));
    expect(item.filePath).not.toBe(p1.filePath);
    expect(existsSync(item.filePath!)).toBe(true);
    expect(store.getItem(p1.id)?.status).toBe('played');

    // Once more by someone else: it's already waiting, so that's a vote for it.
    const again = await queue.addAgain(user('carol'), p1.id);
    expect(again).toMatchObject({ duplicate: true, voted: true });
    expect(store.voters('votes', [item.id]).get(item.id)?.has(user('carol').id)).toBe(true);
  });

  it('says so when an upload’s file is gone', async () => {
    const { queue, played, user } = setup();
    const p1 = played('alice', 'p1', 1000, { sourceKind: 'upload', url: null, filePath: null });
    await expect(queue.addAgain(user('bob'), p1.id)).rejects.toThrow(/file has been deleted/);
  });

  it('shows which songs can be added again', () => {
    const { party, played } = setup();
    const now = Date.now();
    played('alice', 'link', now - 3000, { url: 'https://example.com/a.mp3', filePath: null });
    played('alice', 'kept', now - 2000, { url: null, filePath: '/tmp/kept.mp3' });
    played('alice', 'gone', now - 1000, { url: null, filePath: null });
    const recent = party.forUser(party.buildBase(), null).recent;
    expect(Object.fromEntries(recent.map((i) => [i.title, i.addable]))).toEqual({ link: true, kept: true, gone: false });
  });

  it('lists every song of the last 24 hours, newest first', () => {
    const { store, party, played } = setup();
    const now = Date.now();
    played('alice', 'yesterday', now - 25 * 60 * 60_000);
    for (let i = 1; i <= 7; i++) played('bob', `song ${i}`, now - (8 - i) * 60_000);
    const recent = party.forUser(party.buildBase(), null).recent;
    expect(recent.map((i) => i.title)).toEqual(['song 7', 'song 6', 'song 5', 'song 4', 'song 3', 'song 2', 'song 1']);

    // The older song is still kept: it's counted in the history and can play in quiet moments.
    expect(store.countFinishedItems()).toBe(8);
    const fillers = new FillerPicker(store, { canPlay: () => true, fileExists: () => true, random: () => 0 });
    expect(fillers.pick()?.title).toBe('yesterday');

    // The party screen doesn't show the list, so it isn't sent there.
    expect(party.displayState(party.buildBase()).party.recent).toEqual([]);
  });

  it('lets co-hosts remove a song: every play of it and its files', async () => {
    const { store, party, played, user } = setup();
    const first = played('alice', 'p1', 1000, { sourceRef: 'song-1', filePath: tempFile('a.mp3') });
    const second = played('bob', 'p1', 2000, { sourceRef: 'song-1', filePath: tempFile('b.mp3') });
    const other = played('bob', 'p2', 3000, { sourceRef: 'song-2' });

    await expect(party.removeFromHistory(user('carol'), first.id)).rejects.toThrow(/Only co-hosts/);
    expect(store.getItem(first.id)).toBeDefined();

    store.setRole(user('carol').id, 'cohost');
    await party.removeFromHistory(store.getUser(user('carol').id)!, first.id);
    expect(store.getItem(first.id)).toBeUndefined();
    expect(store.getItem(second.id)).toBeUndefined();
    expect(existsSync(first.filePath!)).toBe(false);
    expect(existsSync(second.filePath!)).toBe(false);
    expect(store.getItem(other.id)?.status).toBe('played');
  });

  it('stops that song if it’s playing as a song from earlier, and another follows', async () => {
    const { store, playback, party, file, played, user } = setup();
    const p1 = played('alice', 'p1', 1000);
    const p2 = played('bob', 'p2', 2000);
    store.updateSettings({ fillWithPastSongs: true });
    store.setRole(user('carol').id, 'cohost');
    playback.init();
    await playback.resume();
    await vi.waitFor(() => expect(file.played).toEqual([p1.id]));

    await party.removeFromHistory(store.getUser(user('carol').id)!, p1.id);
    await vi.waitFor(() => expect(file.played).toEqual([p1.id, p2.id]));
    expect(playback.filler).toBe(true);
  });
});

describe('chooseFiller', () => {
  const songs = [{ id: 'a', heardAt: 30 }, { id: 'b', heardAt: 10 }, { id: 'c', heardAt: 40 }, { id: 'd', heardAt: 20 }];

  it('picks at random among the half heard longest ago', () => {
    expect(chooseFiller(songs, () => 0)?.id).toBe('b');
    expect(chooseFiller(songs, () => 0.99)?.id).toBe('d');
  });

  it('handles one song and none', () => {
    expect(chooseFiller([songs[0]!], () => 0.5)?.id).toBe('a');
    expect(chooseFiller([], () => 0)).toBeUndefined();
  });
});

describe('choosing a player', () => {
  it('plays a song with its other player when the first can’t start it', async () => {
    // Like Roon: it plays everything while it's up, and the songs' own players take over when it isn't.
    const roon = new FakeAdapter('roon');
    let roonUp = true;
    roon.play = async () => {
      roonUp = false;
      throw new Error('The Roon zone isn’t available.');
    };
    const { store, playback, file, add } = setup((adapters) => ({
      all: [...adapters.values(), roon],
      for: (item) => (roonUp ? roon : adapters.get(item.playKind)),
    }));
    const a1 = add('alice', 'a1');
    playback.init();
    await settle();
    expect(file.played).toEqual([a1.id]);
    expect(store.getItem(a1.id)!.status).toBe('playing');
  });
});
