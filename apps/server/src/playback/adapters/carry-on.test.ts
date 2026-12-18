import { afterEach, describe, expect, it } from 'vitest';
import type { QueueItem } from '../../db/store.ts';
import type { SpotifyState } from './spotify-script.ts';
import { SpotifyDesktopAdapter } from './spotify-desktop.ts';
import { TidalDesktopAdapter } from './tidal-desktop.ts';
import { PAUSE_BUTTON, type TidalDomState } from './tidal-selectors.ts';
import type { PlayerAdapter } from './types.ts';

// After a restart, the TIDAL and Spotify apps play on: each adapter takes over the song it has.
// The apps are stood in for here; tidal-selectors.test.ts and spotify-script.test.ts cover reading them.

const item = (playRef: string) => ({ id: 7, playRef, title: 'Song', artist: 'Band', durationMs: 200_000 }) as QueueItem;
const ended = (adapter: PlayerAdapter) => new Promise<number>((resolve) => adapter.once('ended', ({ itemId }) => resolve(itemId)));

const adapters: PlayerAdapter[] = [];
afterEach(async () => {
  for (const a of adapters.splice(0)) await a.dispose();
});

/** A TIDAL adapter whose app shows `dom.state`; clicks are recorded. */
function tidal(enabled = true) {
  const adapter = new TidalDesktopAdapter(() => ({ tidalEnabled: enabled, tidalDebugPort: 0 }));
  adapters.push(adapter);
  const dom: { state: TidalDomState } = {
    state: { trackId: '42', playing: true, current: '1:01', duration: '3:20', title: 'Song', artist: 'Band' },
  };
  const clicks: string[] = [];
  Object.assign(adapter, {
    debugPortOpen: async () => true,
    connect: async () => ({ evaluate: async () => dom.state }),
    click: async (selector: string) => void clicks.push(selector),
    disconnect: async () => {},
  });
  return { adapter, dom, clicks };
}

/** A Spotify adapter whose app is in `app.state`; commands are recorded. */
function spotify() {
  const adapter = new SpotifyDesktopAdapter(() => ({ spotifyEnabled: true }));
  adapters.push(adapter);
  const app: { state: SpotifyState } = {
    state: { running: true, playing: true, positionMs: 61_000, track: { id: 'spotify:track:abc', name: 'Song', artist: 'Band', durationMs: 200_000 } },
  };
  const commands: string[] = [];
  Object.assign(adapter, {
    state: async () => app.state,
    command: async (cmd: string) => void commands.push(cmd),
  });
  return { adapter, app, commands };
}

describe('TIDAL after a restart', () => {
  it('carries on with the song it plays, and pauses TIDAL at its end', async () => {
    const { adapter, dom, clicks } = tidal();
    expect(await adapter.adopt(item('42'))).toEqual({ itemId: 7, positionMs: 61_000, durationMs: 200_000, playing: true });
    const end = ended(adapter);
    dom.state = { ...dom.state, current: '3:19' };
    expect(await end).toBe(7);
    expect(clicks).toEqual([PAUSE_BUTTON]);
  });

  it('carries on with it paused', async () => {
    const { adapter, dom } = tidal();
    dom.state = { ...dom.state, playing: false };
    expect(await adapter.adopt(item('42'))).toMatchObject({ positionMs: 61_000, playing: false });
  });

  it('doesn’t when TIDAL has moved on, the song is over or TIDAL is off', async () => {
    const moved = tidal();
    moved.dom.state = { ...moved.dom.state, trackId: '43' };
    expect(await moved.adapter.adopt(item('42'))).toBeNull();

    const over = tidal();
    over.dom.state = { ...over.dom.state, playing: false, current: '3:20' };
    expect(await over.adapter.adopt(item('42'))).toBeNull();

    expect(await tidal(false).adapter.adopt(item('42'))).toBeNull();
  });
});

describe('Spotify after a restart', () => {
  it('carries on with the song it plays, and pauses Spotify at its end', async () => {
    const { adapter, app, commands } = spotify();
    expect(await adapter.adopt(item('abc'))).toEqual({ itemId: 7, positionMs: 61_000, durationMs: 200_000, playing: true });
    const end = ended(adapter);
    app.state = { ...app.state, positionMs: 199_500 };
    expect(await end).toBe(7);
    expect(commands).toEqual(['pause']);
  });

  it('doesn’t when Spotify plays another song or an ad, or isn’t running', async () => {
    const other = spotify();
    other.app.state = { ...other.app.state, track: { ...other.app.state.track!, id: 'spotify:track:xyz', name: 'Other' } };
    expect(await other.adapter.adopt(item('abc'))).toBeNull();

    const ad = spotify();
    ad.app.state = { ...ad.app.state, track: { id: 'spotify:ad:1', name: 'Ad', artist: '', durationMs: 30_000 } };
    expect(await ad.adapter.adopt(item('abc'))).toBeNull();

    const quit = spotify();
    quit.app.state = { running: false, playing: false, positionMs: 0, track: null };
    expect(await quit.adapter.adopt(item('abc'))).toBeNull();
    expect(quit.commands).toEqual([]);
  });
});
