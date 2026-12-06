import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { QueueItem } from '../../db/store.ts';
import type { RoonClient, RoonScope, RoonZone } from '../../roon/connection.ts';
import type { CopyProgress, LibraryStatus } from '../../roon/library.ts';
import type { RoonTrack } from '../../roon/match.ts';
import { catalogQuery, copyStatus, RoonAdapter, type RoonLibraryLike, type RoonTiming } from './roon.ts';
import type { ProgressEvent } from './types.ts';

const ZONE = 'zone-1';

/** A Roon Core that behaves like the real one: "Play Now" replaces the queue, and the zone stops after the last song. */
class FakeRoon extends EventEmitter<{ changed: []; zone: [RoonZone] }> implements RoonClient {
  paired = true;
  coreName = 'Studio';
  coreVersion = '2.75';
  catalog: RoonTrack[] = [{ title: 'Get Lucky (feat. Pharrell Williams and Nile Rodgers)', subtitle: 'Thomas Bangalter, Daft Punk' }];
  library: RoonTrack[] = [];
  /** Titles sent with "Play Now". */
  plays: string[] = [];
  controls: string[] = [];
  settingsChanges: unknown[] = [];
  volumes: number[] = [];
  /** How many "Play Now" commands get stuck, like the first one after a device wakes up. */
  stuck = 0;
  private readonly map = new Map<string, RoonZone>([
    [
      ZONE,
      {
        id: ZONE,
        name: 'Living Room',
        state: 'stopped',
        nowPlaying: null,
        settings: { loop: 'disabled', shuffle: false, autoRadio: true },
        volume: { outputId: 'out-1', min: -80, max: 0, step: 0.5, value: -20 },
      },
    ],
  ]);

  zones() {
    return [...this.map.values()];
  }
  zone(id: string) {
    return this.map.get(id);
  }
  async searchTracks(_query: string, scope: RoonScope) {
    return scope === 'library' ? this.library : this.catalog;
  }
  async image(key: string) {
    return key === 'art-1' ? { contentType: 'image/jpeg', data: Buffer.from('jpeg') } : null;
  }
  async playTrack(_zoneId: string, _query: string, scope: RoonScope, choose: (tracks: RoonTrack[]) => RoonTrack | null) {
    const chosen = choose(scope === 'library' ? this.library : this.catalog);
    if (!chosen) return null;
    this.plays.push(chosen.title);
    if (this.stuck > 0) this.stuck--;
    else setTimeout(() => this.set({ state: 'playing', nowPlaying: { title: chosen.title, artist: 'Daft Punk', positionMs: 0, lengthMs: 248_000 } }), 1);
    return chosen;
  }
  async control(_zoneId: string, control: 'play' | 'pause') {
    this.controls.push(control);
    setTimeout(() => this.set({ state: control === 'pause' ? 'paused' : 'playing' }), 1);
  }
  async changeSettings(_zoneId: string, settings: { loop?: 'loop' | 'loop_one' | 'disabled'; auto_radio?: boolean }) {
    this.settingsChanges.push(settings);
    const z = this.map.get(ZONE)!;
    this.set({ settings: { ...z.settings, loop: settings.loop ?? z.settings.loop, autoRadio: settings.auto_radio ?? z.settings.autoRadio } });
  }
  async setVolume(_outputId: string, value: number) {
    this.volumes.push(value);
  }

  set(patch: Partial<RoonZone>) {
    const zone = { ...this.map.get(ZONE)!, ...patch };
    this.map.set(ZONE, zone);
    this.emit('zone', zone);
  }
  seek(seconds: number) {
    const z = this.map.get(ZONE)!;
    this.set({ nowPlaying: { ...z.nowPlaying!, positionMs: seconds * 1000 } });
  }
  remove() {
    this.map.delete(ZONE);
    this.emit('changed');
  }
}

const library = (status: LibraryStatus = 'ok'): RoonLibraryLike & { ensured: number[]; progress: CopyProgress | null; copyMs: number } => {
  const lib = {
    ensured: [] as number[],
    /** What copyProgress says while a copy runs. */
    progress: null as CopyProgress | null,
    /** How long a copy takes. */
    copyMs: 0,
    status,
    root: '/Volumes/roon',
    check: async () => status,
    ensure: async (item: QueueItem) => {
      lib.ensured.push(item.id);
      if (lib.copyMs > 0) await wait(lib.copyMs);
      lib.progress = null;
      return { path: `/Volumes/roon/AudioBadger/${item.title}.mp3`, title: item.title, artist: item.artist };
    },
    copyProgress: () => lib.progress,
  };
  return lib;
};

const TIMING: RoonTiming = {
  resendAfterMs: 60,
  findTimeoutMs: 400,
  catalogRetryMs: [10, 10],
  copyStatusMs: 10,
  tickMs: 10,
  settleMs: 200,
  end: { nearEndMs: 0, endedSlackMs: 2_500, startTimeoutMs: 300 },
};

function item(extra: Partial<QueueItem> = {}): QueueItem {
  return {
    id: 1,
    userId: 1,
    sourceKind: 'spotify',
    sourceRef: 'spotify:track:abc',
    url: null,
    playKind: 'spotify',
    playRef: 'abc',
    filePath: null,
    title: 'Get Lucky (feat. Pharrell Williams & Nile Rodgers)',
    artist: 'Daft Punk',
    artworkUrl: null,
    durationMs: 248_000,
    status: 'playing',
    fallback: null,
    error: null,
    addedAt: 0,
    startedAt: null,
    endedAt: null,
    ...extra,
  } as QueueItem;
}

function setup(lib = library()) {
  const roon = new FakeRoon();
  const settings = { roonEnabled: true, roonZoneId: ZONE };
  const adapter = new RoonAdapter(roon, lib, () => settings, TIMING);
  const progress: ProgressEvent[] = [];
  const ended: number[] = [];
  const errors: string[] = [];
  adapter.on('progress', (e) => progress.push(e));
  adapter.on('ended', (e) => ended.push(e.itemId));
  adapter.on('error', (e) => errors.push(e.error.message));
  return { roon, adapter, settings, lib, progress, ended, errors };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('RoonAdapter', () => {
  it('plays a Spotify song from Roon’s catalog until the zone stops at its end', async () => {
    const { roon, adapter, progress, ended } = setup();
    await adapter.play(item());
    expect(roon.plays).toEqual(['Get Lucky (feat. Pharrell Williams and Nile Rodgers)']);
    // Roon Radio would start something after the song.
    expect(roon.settingsChanges).toEqual([{ auto_radio: false, loop: 'disabled' }]);

    roon.seek(120);
    expect(progress.at(-1)).toEqual({ itemId: 1, positionMs: 120_000, durationMs: 248_000, playing: true });
    roon.seek(247);
    expect(ended).toEqual([]);
    // The end of a song: Roon empties its queue and the zone stops.
    roon.set({ state: 'stopped', nowPlaying: null });
    expect(ended).toEqual([1]);
    expect(roon.controls).toEqual([]);

    // Roon Radio comes back once AudioBadger lets go of the zone.
    await adapter.release();
    expect(roon.settingsChanges.at(-1)).toEqual({ loop: 'disabled', auto_radio: true });
  });

  it('plays a file once Roon has added it to its library', async () => {
    const { roon, adapter, lib } = setup();
    const file = item({ id: 2, playKind: 'file', title: 'Morning Ferry', artist: 'Harbor Lights', filePath: '/tmp/a.mp3' });
    setTimeout(() => roon.library.push({ title: 'Morning Ferry', subtitle: 'Harbor Lights' }), 100);
    await adapter.play(file);
    expect(lib.ensured).toEqual([2]);
    expect(roon.plays).toEqual(['Morning Ferry']);
  });

  it('says how the copy is going, then that it waits for Roon’s library, while a file starts', async () => {
    const { roon, adapter, lib } = setup();
    const statuses: (string | null)[] = [];
    adapter.on('status', (s) => statuses.push(s.message));
    lib.progress = { state: 'copying', fraction: 0.456 };
    lib.copyMs = 60;
    setTimeout(() => roon.library.push({ title: 'Morning Ferry', subtitle: 'Harbor Lights' }), 150);
    await adapter.play(item({ id: 2, playKind: 'file', title: 'Morning Ferry', artist: 'Harbor Lights', filePath: '/tmp/a.mp3' }));
    expect(statuses[0]).toBe('Copying the song to Roon… 45%');
    expect([...new Set(statuses)]).toEqual(['Copying the song to Roon… 45%', 'Waiting for Roon to add the song to its library…', null]);
    expect(roon.plays).toEqual(['Morning Ferry']);
  });

  it('describes a copy for guests', () => {
    expect(copyStatus(null)).toBeNull();
    expect(copyStatus({ state: 'waiting' })).toBe('Getting the song ready for Roon…');
    expect(copyStatus({ state: 'copying', fraction: null })).toBe('Copying the song to Roon…');
    expect(copyStatus({ state: 'copying', fraction: 0.999 })).toBe('Copying the song to Roon… 99%');
  });

  it('gives up on a file Roon doesn’t add to its library', async () => {
    const { roon, adapter } = setup();
    const file = item({ id: 2, playKind: 'file', title: 'Morning Ferry', artist: 'Harbor Lights', filePath: '/tmp/a.mp3' });
    await expect(adapter.play(file)).rejects.toThrow('Roon didn’t add the song to its library.');
    expect(roon.plays).toEqual([]);
  });

  it('sends “Play Now” again when the zone doesn’t start, and says why it’s waiting', async () => {
    const { roon, adapter } = setup();
    const notices: (string | null)[] = [];
    adapter.on('notice', (n) => notices.push(n.message));
    roon.stuck = 1;
    await adapter.play(item());
    expect(roon.plays).toHaveLength(2);
    expect(notices).toEqual(['Waiting for Living Room to start playing. Roon may be waking it up.', null]);
  });

  it('fails, and keeps quiet, when the song never starts', async () => {
    const { roon, adapter } = setup();
    roon.stuck = 5;
    await expect(adapter.play(item())).rejects.toThrow('Roon didn’t start the song.');
    expect(roon.controls).toEqual(['pause']);
  });

  it('searches again when Roon answers before its TIDAL results are in', async () => {
    const { roon, adapter } = setup();
    const search = roon.playTrack.bind(roon);
    let calls = 0;
    roon.playTrack = async (...args) => (++calls < 3 ? null : search(...args));
    await adapter.play(item());
    expect(calls).toBe(3);
    expect(roon.plays).toEqual(['Get Lucky (feat. Pharrell Williams and Nile Rodgers)']);
  });

  it('tells what it searched for and what Roon returned', async () => {
    const { adapter } = setup();
    const found = await adapter.find({ title: 'Get Lucky (feat. Pharrell Williams)', artist: 'Daft Punk, Pharrell Williams' });
    expect(found.query).toBe('Daft Punk Get Lucky');
    expect(found.match?.title).toBe('Get Lucky (feat. Pharrell Williams and Nile Rodgers)');
    expect((await adapter.find({ title: 'Something Else', artist: 'Nobody' })).match).toBeNull();
  });

  it('searches for the title alone when Roon’s artist line starts with a composer', async () => {
    const { roon, adapter } = setup();
    const queries: string[] = [];
    roon.searchTracks = async (query: string) => (queries.push(query), query === 'Get Lucky' ? roon.catalog : []);
    const found = await adapter.find({ title: 'Get Lucky', artist: 'Thomas Bangalter, Daft Punk' });
    expect(queries).toEqual(['Thomas Bangalter Get Lucky', 'Get Lucky']);
    expect(found).toMatchObject({ query: 'Get Lucky', match: { title: 'Get Lucky (feat. Pharrell Williams and Nile Rodgers)' } });
  });

  it('lets guests search its catalog, with artwork', async () => {
    const { roon, adapter } = setup();
    roon.catalog = Array.from({ length: 20 }, (_, i) => ({ title: `Song ${i}`, subtitle: 'Someone', imageKey: i === 0 ? 'art-1' : null }));
    const found = await adapter.search('song');
    expect(found).toHaveLength(12);
    expect(found[0]).toEqual({ title: 'Song 0', subtitle: 'Someone', imageKey: 'art-1' });
    expect(await adapter.image('art-1')).toEqual({ contentType: 'image/jpeg', data: Buffer.from('jpeg') });
    expect(await adapter.image('nope')).toBeNull();
  });

  it('fails when Roon has no match', async () => {
    const { roon, adapter } = setup();
    await expect(adapter.play(item({ title: 'Lose Yourself to Dance' }))).rejects.toThrow('Roon found no match for this song.');
    expect(roon.plays).toEqual([]);
  });

  it('stops something else that starts in the zone, and moves on', async () => {
    const { roon, adapter, ended } = setup();
    await adapter.play(item());
    roon.set({ nowPlaying: { title: 'Something from the Roon app', artist: '', positionMs: 0, lengthMs: 100_000 } });
    expect(ended).toEqual([1]);
    expect(roon.controls).toEqual(['pause']);
  });

  it('tells its own pause and resume apart from a pause in the Roon app', async () => {
    const { roon, adapter, progress } = setup();
    await adapter.play(item());
    await adapter.pause();
    // A late update from before the pause doesn't count as a resume.
    roon.seek(3);
    expect(progress.filter((p) => p.playing && p.positionMs === 3000)).toEqual([]);
    await wait(10);
    expect(progress.at(-1)?.playing).toBe(false);
    await adapter.resume();
    await wait(10);
    expect(progress.at(-1)?.playing).toBe(true);

    // Paused in the Roon app.
    roon.set({ state: 'paused' });
    expect(progress.at(-1)?.playing).toBe(false);
  });

  it('reports an error when the zone goes away', async () => {
    const { roon, adapter, errors } = setup();
    await adapter.play(item());
    roon.remove();
    await wait(30);
    expect(errors).toEqual(['The Roon zone went away.']);
  });

  it('maps the zone’s volume to 0–100', async () => {
    const { roon, adapter } = setup();
    expect(adapter.volume()).toBe(75);
    await adapter.setVolume(50);
    expect(roon.volumes).toEqual([-40]);
  });

  it('explains what’s missing on the Music sources page', async () => {
    const { roon, adapter, settings } = setup(library('unreachable'));
    expect((await adapter.health()).detail).toBe(
      'Plays in Living Room (Studio). Roon’s folder (/Volumes/roon) can’t be reached, so uploads and YouTube songs play on this Mac.',
    );
    settings.roonZoneId = 'gone';
    expect(await adapter.health()).toMatchObject({ ok: false, detail: expect.stringContaining('the zone isn’t available') });
    roon.paired = false;
    expect(await adapter.health()).toMatchObject({ ok: false, detail: expect.stringContaining('Settings → Extensions') });
    expect(adapter.active).toBe(false);
  });

  it('searches with the first artist and the plain title', () => {
    expect(catalogQuery({ title: 'Get Lucky (feat. Pharrell Williams) - Radio Edit', artist: 'Daft Punk, Pharrell Williams' })).toBe(
      'Daft Punk Get Lucky',
    );
  });
});
