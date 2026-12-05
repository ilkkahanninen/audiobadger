import { EventEmitter } from 'node:events';
import type { PlayKind, SourceHealth } from '@badger/shared';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config.ts';
import { openDb } from '../db/db.ts';
import { Store, type NewQueueItem, type QueueItem, type User } from '../db/store.ts';
import type { YtDlp } from '../media/ytdlp.ts';
import { Party } from '../party.ts';
import { QueueService } from '../queue/queue-service.ts';
import { SourceMonitor } from '../sources.ts';
import type { AdapterEvents, PlayerAdapter } from './adapters/types.ts';
import { PlaybackController } from './controller.ts';

class FakeAdapter extends EventEmitter<AdapterEvents> implements PlayerAdapter {
  played: number[] = [];
  stopped = 0;
  failIds = new Set<number>();
  constructor(readonly kind: PlayKind) {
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
  async resume() {}
  async stop() {
    this.stopped++;
  }
  async dispose() {}
  end(itemId: number) {
    this.emit('ended', { itemId });
  }
}

const silent = { info() {}, warn() {}, error() {} };

function setup() {
  const store = new Store(openDb(':memory:'));
  const ytdlp = { search: async () => [], version: async () => '1' } as unknown as YtDlp;
  const sources = new SourceMonitor(ytdlp, []);
  const config = { mediaDir: '/nonexistent', uploadsDir: '/nonexistent', port: 0 } as AppConfig;
  const queue = new QueueService(store, config, ytdlp, sources, silent);
  const file = new FakeAdapter('file');
  const tidal = new FakeAdapter('tidal');
  const spotify = new FakeAdapter('spotify');
  const adapters = new Map<PlayKind, PlayerAdapter>([
    ['file', file],
    ['tidal', tidal],
    ['spotify', spotify],
  ]);
  const playback = new PlaybackController(store, adapters, queue, silent);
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
  return { store, queue, playback, party, file, tidal, spotify, user, add };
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

  it('does not count votes for your own song', async () => {
    const { queue, add, user } = setup();
    const a1 = add('alice', 'a1');
    expect(() => queue.vote(user('alice'), a1.id, true)).toThrow(/own song/);
    queue.vote(user('bob'), a1.id, true);
  });
});
