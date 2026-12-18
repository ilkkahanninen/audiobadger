import { describe, expect, it, vi } from 'vitest';
import { isoDurationMs, parseCovers, parseSearchTracks, parseTrackDetails, TidalApi } from './tidal-api.ts';

// Shaped like openapi.tidal.com/v2 responses (JSON:API), trimmed to the fields used.
const SEARCH = {
  data: [
    {
      id: 'LE1YpuD9BXaIdBg2FXag',
      type: 'searchResults',
      attributes: { trackingId: 'x' },
      relationships: {
        tracks: {
          data: [
            { id: '1', type: 'tracks' },
            { id: '2', type: 'tracks' },
            { id: '3', type: 'tracks' },
          ],
        },
      },
    },
  ],
  // Not in the search's order.
  included: [
    { id: '3', type: 'tracks', attributes: { title: '', duration: 'PT3M' } },
    { id: '2', type: 'tracks', attributes: { title: 'Get Lucky (Radio Edit)', version: 'Radio Edit', duration: 'PT1H2M3.5S' } },
    { id: '1', type: 'tracks', attributes: { title: 'Get Lucky', version: 'Radio Edit', duration: 'PT4M8S' } },
  ],
};
const TRACKS = {
  data: [
    {
      id: '1',
      type: 'tracks',
      attributes: { title: 'Get Lucky' },
      relationships: {
        artists: { data: [{ id: 'a1', type: 'artists' }, { id: 'a2', type: 'artists' }] },
        albums: { data: [{ id: 'al1', type: 'albums' }] },
      },
    },
    { id: '2', type: 'tracks', attributes: { title: 'Get Lucky (Radio Edit)' }, relationships: { artists: { data: [] } } },
  ],
  included: [
    { id: 'a1', type: 'artists', attributes: { name: 'Daft Punk' } },
    { id: 'a2', type: 'artists', attributes: { name: 'Pharrell Williams' } },
    { id: 'al1', type: 'albums', attributes: { title: 'Random Access Memories' } },
  ],
};
const ALBUMS = {
  data: [{ id: 'al1', type: 'albums', attributes: { title: 'Random Access Memories' }, relationships: { coverArt: { data: [{ id: 'art1', type: 'artworks' }] } } }],
  included: [
    {
      id: 'art1',
      type: 'artworks',
      attributes: {
        files: [
          { href: 'https://resources.tidal.com/1280.jpg', meta: { width: 1280, height: 1280 } },
          { href: 'https://resources.tidal.com/320.jpg', meta: { width: 320, height: 320 } },
          { href: 'https://resources.tidal.com/80.jpg', meta: { width: 80, height: 80 } },
        ],
      },
    },
  ],
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/vnd.api+json' } });
const keys = { tidalClientId: 'id', tidalClientSecret: 'secret', tidalCountry: '' };

/** A TIDAL that answers by path; `token` counts sign-ins. */
function fakeTidal(overrides: { search?: () => Response; token?: () => Response; tracks?: () => Response } = {}) {
  const calls: URL[] = [];
  let tokens = 0;
  const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    if (url.hostname === 'auth.tidal.com') {
      expect(init?.headers).toMatchObject({ authorization: `Basic ${Buffer.from('id:secret').toString('base64')}` });
      tokens++;
      return overrides.token?.() ?? json({ access_token: `token-${tokens}`, expires_in: 86400 });
    }
    if (url.pathname === '/v2/searchResults') return overrides.search?.() ?? json(SEARCH);
    if (url.pathname === '/v2/tracks') return overrides.tracks?.() ?? json(TRACKS);
    if (url.pathname === '/v2/albums') return json(ALBUMS);
    return json({ errors: [{ detail: 'Not found' }] }, 404);
  }) as unknown as typeof fetch;
  return { fetchFn, calls, tokens: () => tokens };
}

describe('parsing TIDAL’s answers', () => {
  it('reads search results in order, adding the version unless the title has it', () => {
    expect(parseSearchTracks(SEARCH)).toEqual([
      { id: '1', title: 'Get Lucky (Radio Edit)', durationMs: 248_000 },
      { id: '2', title: 'Get Lucky (Radio Edit)', durationMs: 3_723_500 },
    ]);
    expect(parseSearchTracks(null)).toEqual([]);
    expect(parseSearchTracks({ data: 'nonsense' })).toEqual([]);
  });

  it('reads artists in order, albums, and the cover closest to 320 px', () => {
    expect(parseTrackDetails(TRACKS)).toEqual(
      new Map([
        ['1', { artists: ['Daft Punk', 'Pharrell Williams'], albumId: 'al1' }],
        ['2', { artists: [], albumId: null }],
      ]),
    );
    expect(parseCovers(ALBUMS)).toEqual(new Map([['al1', 'https://resources.tidal.com/320.jpg']]));
  });

  it('reads ISO 8601 durations', () => {
    expect(isoDurationMs('PT3M22S')).toBe(202_000);
    expect(isoDurationMs('PT45S')).toBe(45_000);
    expect(isoDurationMs('PT')).toBeNull();
    expect(isoDurationMs('3:22')).toBeNull();
    expect(isoDurationMs(202)).toBeNull();
  });
});

describe('TidalApi', () => {
  it('searches, then looks up artists and covers, signing in once', async () => {
    const tidal = fakeTidal();
    const api = new TidalApi(() => keys, tidal.fetchFn, 'FI');
    expect(await api.search('get lucky')).toEqual([
      { id: '1', title: 'Get Lucky (Radio Edit)', artist: 'Daft Punk, Pharrell Williams', artworkUrl: 'https://resources.tidal.com/320.jpg', durationMs: 248_000 },
      { id: '2', title: 'Get Lucky (Radio Edit)', artist: null, artworkUrl: null, durationMs: 3_723_500 },
    ]);
    const [, search, tracks, albums] = tidal.calls;
    expect(search!.pathname).toBe('/v2/searchResults');
    expect(search!.searchParams.get('filter[query]')).toBe('get lucky');
    expect(search!.searchParams.get('countryCode')).toBe('FI');
    expect(tracks!.searchParams.getAll('filter[id]')).toEqual(['1', '2']);
    expect(tracks!.searchParams.getAll('include')).toEqual(['artists', 'albums']);
    expect(albums!.searchParams.getAll('filter[id]')).toEqual(['al1']);

    await api.search('get lucky');
    expect(tidal.tokens()).toBe(1);
  });

  it('looks up a track’s length, for checking the one the TIDAL app shows', async () => {
    const tidal = fakeTidal({ tracks: () => json({ data: [{ id: '42', type: 'tracks', attributes: { title: 'Make A Move', duration: 'PT2M12S' } }] }) });
    const api = new TidalApi(() => keys, tidal.fetchFn, 'FI');
    expect(await api.durationOf('42')).toBe(132_000);
    expect(await api.durationOf('43')).toBeNull();
    const call = tidal.calls.at(-1)!;
    expect(call.searchParams.getAll('filter[id]')).toEqual(['43']);
    expect(call.searchParams.get('countryCode')).toBe('FI');
  });

  it('uses the country from Settings, and finds nothing without more calls', async () => {
    const tidal = fakeTidal({ search: () => json({ data: [{ id: 's', type: 'searchResults', relationships: { tracks: { data: [] } } }] }) });
    const api = new TidalApi(() => ({ ...keys, tidalCountry: 'US' }), tidal.fetchFn, 'FI');
    expect(await api.search('zzz')).toEqual([]);
    expect(tidal.calls.map((u) => u.pathname)).toEqual(['/v1/oauth2/token', '/v2/searchResults']);
    expect(tidal.calls[1]!.searchParams.get('countryCode')).toBe('US');
  });

  it('signs in again once when TIDAL stops accepting its token', async () => {
    let first = true;
    const tidal = fakeTidal({ search: () => (first ? ((first = false), json({}, 401)) : json({ data: [] })) });
    const api = new TidalApi(() => keys, tidal.fetchFn, 'FI');
    expect(await api.search('x')).toEqual([]);
    expect(tidal.tokens()).toBe(2);
  });

  it('explains what went wrong', async () => {
    const refused = new TidalApi(() => keys, fakeTidal({ token: () => json({ error: 'invalid_client' }, 401) }).fetchFn, 'FI');
    await expect(refused.search('x')).rejects.toThrow('TIDAL refused the client ID and secret. Check them in Settings.');

    const broken = new TidalApi(() => keys, fakeTidal({ search: () => json({ errors: [{ detail: 'Bad country' }] }, 400) }).fetchFn, 'FI');
    await expect(broken.search('x')).rejects.toThrow('TIDAL answered 400: Bad country.');
  });

  it('reports whether guests can search', async () => {
    const off = new TidalApi(() => ({ ...keys, tidalClientSecret: '' }), fakeTidal().fetchFn, 'FI');
    expect(await off.health()).toMatchObject({ id: 'tidal-search', ok: false, disabled: true });

    const on = new TidalApi(() => keys, fakeTidal().fetchFn, 'FI');
    expect(await on.health()).toMatchObject({ ok: true, detail: 'Guests can search TIDAL’s catalog for FI.' });

    const refused = new TidalApi(() => keys, fakeTidal({ token: () => json({}, 400) }).fetchFn, 'FI');
    expect(await refused.health()).toMatchObject({ ok: false, detail: 'TIDAL refused the client ID and secret. Check them in Settings.' });
  });
});
