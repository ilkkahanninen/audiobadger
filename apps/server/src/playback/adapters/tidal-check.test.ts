import { describe, expect, it } from 'vitest';
import { describeCheck, judgeTidal, listOf, type TidalReading } from './tidal-check.ts';
import { TidalDesktopAdapter } from './tidal-desktop.ts';
import { READ_CONTROLS_JS, READ_STATE_JS, trackRow, type TidalControls, type TidalDomState } from './tidal-selectors.ts';

const player = (over: Partial<TidalDomState> = {}): TidalDomState => ({
  trackId: '42',
  playing: false,
  current: '0:21',
  duration: '2:12',
  title: 'Make A Move',
  artist: 'Band',
  ...over,
});
const controls = (over: Partial<TidalControls> = {}): TidalControls => ({ playbackState: 'NOT_PLAYING', playButton: true, volumeButton: true, ...over });
const reading = (over: Partial<TidalReading> = {}): TidalReading => ({
  player: player(),
  controls: controls(),
  album: { rowFound: true, player: player() },
  catalogMs: 132_000,
  ...over,
});

describe('judging TIDAL', () => {
  it('finds nothing wrong when everything reads right', () => {
    expect(judgeTidal(reading())).toEqual({ problems: [], notes: [], complete: true });
  });

  it('catches a length read from the album’s track list (the songs that ended early)', () => {
    const r = reading({ album: { rowFound: true, player: player({ duration: '0:44' }) } });
    expect(judgeTidal(r).problems).toEqual(['read a song’s length while its album’s page is open, so songs would end at the wrong time']);
  });

  it('catches a length that isn’t the song’s, by TIDAL’s catalog (a 30-second preview, say)', () => {
    const r = reading({ player: player({ duration: '0:30' }), album: { rowFound: true, player: player({ duration: '0:30' }) } });
    expect(judgeTidal(r).problems).toEqual(['read a song’s length: TIDAL shows 0:30 for “Make A Move”, which is 2:12 long']);
    // Whole seconds on the page are no problem.
    expect(judgeTidal(reading({ catalogMs: 133_400 })).problems).toEqual([]);
  });

  it('catches what playing a song depends on', () => {
    const r = reading({
      player: player({ trackId: null, current: null }),
      controls: controls({ playbackState: null, playButton: false }),
      album: { rowFound: false, player: player() },
    });
    expect(judgeTidal(r).problems).toEqual([
      'tell which song TIDAL plays',
      'tell whether TIDAL is playing',
      'find TIDAL’s play and pause buttons',
      'find songs on their albums’ pages, so it can’t start them',
      'read how far a song has played',
    ]);
    expect(judgeTidal(reading({ player: player({ duration: null }), album: null })).problems).toEqual(['read a song’s length']);
    expect(judgeTidal(reading({ player: player({ current: '3:00' }) })).problems).toEqual(['read how far a song has played']);
  });

  it('only notes a missing volume', () => {
    expect(judgeTidal(reading({ controls: controls({ volumeButton: false }) }))).toMatchObject({
      problems: [],
      notes: ['AudioBadger can’t find TIDAL’s volume, so turn it up to full in TIDAL.'],
    });
  });

  it('can’t check much without a song in TIDAL’s player', () => {
    const empty = player({ trackId: null, title: null, current: null, duration: null });
    expect(judgeTidal(reading({ player: empty, album: null, catalogMs: null }))).toEqual({ problems: [], notes: [], complete: false });
  });

  it('says what it found on the host page', () => {
    expect(describeCheck({ problems: [], notes: [], complete: true }, true)).toEqual({
      ok: true,
      detail: 'Connected. AudioBadger can start TIDAL’s songs and follow them to their end.',
    });
    expect(describeCheck({ problems: [], notes: [], complete: false }, true).detail).toBe(
      'Connected. To check that AudioBadger can follow TIDAL’s songs, play any song in TIDAL, then press Check again.',
    );
    const broken = { problems: ['tell which song TIDAL plays', 'read a song’s length'], notes: [], complete: true };
    expect(describeCheck(broken, true)).toEqual({
      ok: false,
      detail:
        'AudioBadger can’t tell which song TIDAL plays and read a song’s length. TIDAL may have changed in an update. TIDAL links added now play from YouTube instead.',
    });
    expect(describeCheck(broken, false).detail).toMatch(/TIDAL links added now can’t be added\.$/);
    expect(listOf(['a', 'b', 'c'])).toBe('a, b and c');
  });
});

/** A TIDAL page: what its player shows, and on a song's album page. Records where it goes. */
function tidalPage(opts: { player: TidalDomState; onAlbum?: TidalDomState; rowFound?: boolean }) {
  const visits: string[] = [];
  let onAlbumPage = false;
  const page = {
    evaluate: async (script: string) => {
      if (script === READ_STATE_JS) return onAlbumPage ? (opts.onAlbum ?? opts.player) : opts.player;
      if (script === READ_CONTROLS_JS) return controls();
      if (script === 'history.back()') {
        visits.push('back');
        onAlbumPage = false;
        return;
      }
      const path = /pushState\(\{\}, '', "([^"]+)"\)/.exec(script)?.[1];
      if (!path) throw new Error(`unexpected script: ${script.slice(0, 40)}`);
      visits.push(path);
      onAlbumPage = true;
    },
    locator: (selector: string) => ({
      first: () => ({
        waitFor: async () => {
          if (selector !== trackRow(opts.player.trackId ?? '') || opts.rowFound === false) throw new Error('Timeout');
        },
      }),
    }),
  };
  return { page, visits };
}

describe('checking TIDAL', () => {
  const adapter = (lengths: Record<string, number> = { '42': 132_000 }) =>
    new TidalDesktopAdapter(
      () => ({ tidalEnabled: true, tidalDebugPort: 0 }),
      async (id) => lengths[id] ?? null,
    );
  const check = (a: TidalDesktopAdapter, page: unknown, version = '2.49.0') =>
    (a as unknown as { check(page: unknown, version: string): Promise<ReturnType<typeof judgeTidal>> }).check(page, version);

  it('opens the song’s album page, as starting it does, and goes back', async () => {
    const a = adapter();
    const { page, visits } = tidalPage({ player: player() });
    expect(await check(a, page)).toEqual({ problems: [], notes: [], complete: true });
    expect(visits).toEqual(['/track/42', 'back']);
  });

  it('finds the length read wrong on the album page', async () => {
    const { page } = tidalPage({ player: player(), onAlbum: player({ duration: '0:44' }) });
    expect((await check(adapter(), page)).problems).toHaveLength(1);
  });

  it('checks once per connection and TIDAL version, and again when asked', async () => {
    const a = adapter();
    const { page, visits } = tidalPage({ player: player() });
    await check(a, page);
    await check(a, page);
    expect(visits).toHaveLength(2);
    await check(a, page, '2.50.0');
    expect(visits).toHaveLength(4);
    a.recheck();
    await check(a, page, '2.50.0');
    expect(visits).toHaveLength(6);
  });

  it('checks again until TIDAL has a song to check with', async () => {
    const a = adapter();
    const none = tidalPage({ player: player({ trackId: null, title: null, current: null, duration: null }) });
    expect((await check(a, none.page)).complete).toBe(false);
    expect(none.visits).toEqual([]);
    const some = tidalPage({ player: player() });
    expect((await check(a, some.page)).complete).toBe(true);
    expect(some.visits).toEqual(['/track/42', 'back']);
  });

  it('only reads the player while AudioBadger plays a TIDAL song', async () => {
    const a = adapter();
    (a as unknown as { session: unknown }).session = { itemId: 1 };
    const { page, visits } = tidalPage({ player: player() });
    expect(await check(a, page)).toEqual({ problems: [], notes: [], complete: true });
    expect(visits).toEqual([]);
    (a as unknown as { session: unknown }).session = null;
  });
});
