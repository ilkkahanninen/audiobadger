import { describe, expect, it } from 'vitest';
import { extractLink, guessProvider, parseLink } from './links.ts';

const SP = '4uLU6hMCjMI75M1A2tKUQC';

describe('parseLink', () => {
  it.each([
    [`https://open.spotify.com/track/${SP}`, SP],
    [`https://open.spotify.com/track/${SP}?si=abc123`, SP],
    [`https://open.spotify.com/intl-fi/track/${SP}`, SP],
    [`https://open.spotify.com/intl-pt-br/track/${SP}?si=x`, SP],
    [`spotify:track:${SP}`, SP],
  ])('parses Spotify track %s', (input, id) => {
    expect(parseLink(input)).toEqual({ kind: 'spotify', trackId: id, url: `https://open.spotify.com/track/${id}` });
  });

  it('reads Spotify albums and playlists as collections', () => {
    expect(parseLink(`https://open.spotify.com/album/${SP}`)).toMatchObject({ kind: 'collection', collection: 'album', id: SP });
    expect(parseLink(`https://open.spotify.com/intl-fi/playlist/${SP}?si=x`)).toMatchObject({ collection: 'playlist', id: SP });
    expect(parseLink(`spotify:playlist:${SP}`)).toMatchObject({ kind: 'collection', collection: 'playlist', id: SP });
    expect(parseLink(`https://open.spotify.com/artist/${SP}`)).toMatchObject({ kind: 'collection', collection: 'artist', id: null });
  });

  it.each([
    'https://tidal.com/browse/track/5183511',
    'https://tidal.com/track/5183511',
    'https://tidal.com/track/5183511/u',
    'https://listen.tidal.com/track/5183511',
    'https://listen.tidal.com/album/5183501/track/5183511',
    'https://tidal.com/browse/track/5183511?u',
  ])('parses TIDAL track %s', (input) => {
    expect(parseLink(input)).toEqual({ kind: 'tidal', trackId: '5183511', url: 'https://tidal.com/browse/track/5183511' });
  });

  it('rejects TIDAL albums', () => {
    expect(parseLink('https://tidal.com/browse/album/5183501')).toMatchObject({ kind: 'collection', provider: 'tidal', id: '5183501' });
    expect(parseLink('https://tidal.com/album/25th-anniversary-of-house-music/5183501')).toMatchObject({ collection: 'album', id: '5183501' });
    expect(parseLink('https://listen.tidal.com/playlist/1b418bb8-90a7-4f87-901d-707993838346')).toMatchObject({
      collection: 'playlist',
      id: '1b418bb8-90a7-4f87-901d-707993838346',
    });
    expect(parseLink('https://tidal.com/browse/mix/0123abcdef')).toMatchObject({ collection: 'mix', id: null });
  });

  it('detects short links', () => {
    expect(parseLink('https://spotify.link/AbCdEf')).toMatchObject({ kind: 'short', provider: 'spotify' });
    expect(parseLink('https://tidal.link/AbCdEf')).toMatchObject({ kind: 'short', provider: 'tidal' });
  });

  it('detects direct audio files', () => {
    expect(parseLink('https://example.com/music/song.MP3?x=1')).toEqual({ kind: 'direct', url: 'https://example.com/music/song.MP3?x=1' });
    expect(parseLink('http://example.com/a.flac')).toMatchObject({ kind: 'direct' });
  });

  it('sends everything else to yt-dlp', () => {
    expect(parseLink('https://www.youtube.com/watch?v=jNQXAC9IVRw')).toMatchObject({ kind: 'ytdlp' });
    expect(parseLink('https://youtu.be/jNQXAC9IVRw')).toMatchObject({ kind: 'ytdlp' });
    expect(parseLink('https://soundcloud.com/forss/flickermood')).toMatchObject({ kind: 'ytdlp' });
    expect(parseLink('https://example.bandcamp.com/track/foo')).toMatchObject({ kind: 'ytdlp' });
  });

  it('extracts links from share text', () => {
    expect(extractLink(`Check out this song! https://open.spotify.com/track/${SP}?si=1.`)).toBe(`https://open.spotify.com/track/${SP}?si=1`);
    expect(parseLink('ON & ON 2009 by Jesse Saunders https://tidal.com/track/5183511/u')).toMatchObject({ kind: 'tidal', trackId: '5183511' });
  });

  it('rejects non-links', () => {
    expect(parseLink('hello world')).toMatchObject({ kind: 'invalid' });
    expect(parseLink('')).toMatchObject({ kind: 'invalid' });
  });
});

describe('guessProvider', () => {
  it('guesses providers', () => {
    expect(guessProvider('https://youtu.be/x')).toBe('youtube');
    expect(guessProvider('https://m.youtube.com/watch?v=x')).toBe('youtube');
    expect(guessProvider('https://on.soundcloud.com/x')).toBe('soundcloud');
    expect(guessProvider(`https://open.spotify.com/track/${SP}`)).toBe('spotify');
    expect(guessProvider('https://a.b/c.mp3')).toBe('file');
    expect(guessProvider('https://vimeo.com/1')).toBe('web');
    expect(guessProvider('nope')).toBeNull();
  });
});
