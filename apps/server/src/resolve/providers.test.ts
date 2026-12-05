import { describe, expect, it } from 'vitest';
import { pickBestMatch } from './fallback.ts';
import { parseSpotifyPage, parseTidalPage } from './providers.ts';

describe('parseSpotifyPage', () => {
  it('reads og tags', () => {
    const html = `<title>Never Gonna Give You Up - Song by Rick Astley | Spotify</title>
      <meta property="og:title" content="Never Gonna Give You Up"/>
      <meta property="og:description" content="Rick Astley · Whenever You Need Somebody · Song · 1987"/>
      <meta property="og:image" content="https://i.scdn.co/image/abc"/>
      <meta name="music:duration" content="214"/>`;
    expect(parseSpotifyPage(html)).toEqual({
      title: 'Never Gonna Give You Up',
      artist: 'Rick Astley',
      artworkUrl: 'https://i.scdn.co/image/abc',
      durationMs: 214_000,
    });
  });
  it('returns null without og:title', () => {
    expect(parseSpotifyPage('<title>Spotify – Web Player</title>')).toBeNull();
  });
});

describe('parseTidalPage', () => {
  it('reads the title tag', () => {
    const html = `<title>ON &amp; ON 2009 by Jesse Saunders on TIDAL</title>
      <meta property="og:title" content="Jesse Saunders - ON &amp; ON 2009"/>
      <meta property="og:image" content="https://resources.tidal.com/x/640x640.jpg"/>`;
    expect(parseTidalPage(html)).toEqual({
      title: 'ON & ON 2009',
      artist: 'Jesse Saunders',
      artworkUrl: 'https://resources.tidal.com/x/640x640.jpg',
      durationMs: null,
    });
  });
  it('falls back to og:title', () => {
    expect(parseTidalPage('<meta property="og:title" content="A - B"/>')).toMatchObject({ artist: 'A', title: 'B' });
  });
});

describe('pickBestMatch', () => {
  const target = { title: 'Never Gonna Give You Up', artist: 'Rick Astley', durationMs: 214_000 };
  it('prefers the original over live versions and covers', () => {
    const results = [
      { id: 'a', url: '', title: 'Rick Astley - Never Gonna Give You Up (Live)', channel: 'Fan', durationMs: 230_000 },
      { id: 'b', url: '', title: 'Never Gonna Give You Up (cover)', channel: 'Someone', durationMs: 214_000 },
      { id: 'c', url: '', title: 'Never Gonna Give You Up', channel: 'Rick Astley - Topic', durationMs: 213_000 },
      { id: 'd', url: '', title: 'Rick Astley - Never Gonna Give You Up (Official Music Video)', channel: 'Rick Astley', durationMs: 212_000 },
    ];
    expect(['c', 'd']).toContain(pickBestMatch(target, results.map((r) => ({ ...r, artworkUrl: null })))?.id);
  });
});
