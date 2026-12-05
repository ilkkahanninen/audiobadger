import { describe, expect, it } from 'vitest';
import { isAd, isWantedTrack, parseSpotifyState, toPolledState } from './spotify-script.ts';

// Shaped like real output of SPOTIFY_JXA from Spotify 1.3.12.
const PLAYING = JSON.stringify({
  running: true,
  state: 'playing',
  positionMs: 12229,
  track: { id: 'spotify:track:3X4r1d2VDYjgPYjAEjbEM7', name: 'Whenever You Need Somebody', artist: 'Rick Astley', durationMs: 233667 },
});

const wanted = { trackId: '3X4r1d2VDYjgPYjAEjbEM7', title: 'Whenever You Need Somebody', artist: 'Rick Astley' };

describe('parseSpotifyState', () => {
  it('reads a playing track', () => {
    expect(parseSpotifyState(PLAYING)).toEqual({
      running: true,
      playing: true,
      positionMs: 12229,
      track: { id: 'spotify:track:3X4r1d2VDYjgPYjAEjbEM7', name: 'Whenever You Need Somebody', artist: 'Rick Astley', durationMs: 233667 },
    });
  });

  it('handles Spotify not running, stopped, and missing durations', () => {
    expect(parseSpotifyState('{"running":false}')).toEqual({ running: false, playing: false, positionMs: 0, track: null });
    expect(parseSpotifyState('{"running":true,"state":"stopped","positionMs":0,"track":null}')).toMatchObject({
      running: true,
      playing: false,
      track: null,
    });
    const paused = parseSpotifyState(
      '{"running":true,"state":"paused","positionMs":500,"track":{"id":"spotify:track:x","name":"n","artist":"a","durationMs":0}}',
    );
    expect(paused.playing).toBe(false);
    expect(paused.track?.durationMs).toBeNull();
  });
});

describe('isAd', () => {
  it('recognises ads by their URI', () => {
    expect(isAd({ id: 'spotify:ad:000000012c0e5f5e00000020162ee8cf', name: 'Spotify', artist: '', durationMs: 30000 })).toBe(true);
    expect(isAd({ id: 'spotify:advert:1', name: '', artist: '', durationMs: 30000 })).toBe(true);
    expect(isAd(parseSpotifyState(PLAYING).track)).toBe(false);
    expect(isAd({ id: 'spotify:episode:4rOoJ6Egrf8K2IrywzwOMk', name: 'e', artist: '', durationMs: 1 })).toBe(false);
    expect(isAd(null)).toBe(false);
  });
});

describe('isWantedTrack', () => {
  const track = (id: string, name = wanted.title, artist = wanted.artist) => ({ id, name, artist, durationMs: 1000 });

  it('matches by id', () => {
    expect(isWantedTrack(track('spotify:track:3X4r1d2VDYjgPYjAEjbEM7', 'Other name'), wanted)).toBe(true);
  });

  it('accepts another copy of the same song (Spotify swaps ids between countries)', () => {
    expect(isWantedTrack(track('spotify:track:AAAAAAAAAAAAAAAAAAAAAA', 'whenever you need somebody '), wanted)).toBe(true);
    // Page metadata can list several artists where the app shows one.
    expect(isWantedTrack(track('spotify:track:AAAAAAAAAAAAAAAAAAAAAA'), { ...wanted, artist: 'Rick Astley, Someone' })).toBe(true);
    expect(isWantedTrack(track('spotify:track:AAAAAAAAAAAAAAAAAAAAAA'), { ...wanted, artist: null })).toBe(true);
  });

  it('rejects other songs, other artists and ads', () => {
    expect(isWantedTrack(track('spotify:track:AAAAAAAAAAAAAAAAAAAAAA', 'Never Gonna Give You Up'), wanted)).toBe(false);
    expect(isWantedTrack(track('spotify:track:AAAAAAAAAAAAAAAAAAAAAA', wanted.title, 'Somebody Else'), wanted)).toBe(false);
    expect(isWantedTrack(track('spotify:ad:AAAAAAAAAAAAAAAAAAAAAA'), wanted)).toBe(false);
    expect(isWantedTrack(null, wanted)).toBe(false);
  });
});

describe('toPolledState', () => {
  it('reports our track under the queued id, and other tracks by their URI', () => {
    expect(toPolledState(parseSpotifyState(PLAYING), wanted)).toEqual({
      trackId: '3X4r1d2VDYjgPYjAEjbEM7',
      playing: true,
      positionMs: 12229,
      durationMs: 233667,
    });
    expect(toPolledState(parseSpotifyState(PLAYING), { trackId: 'other', title: 'Other', artist: null }).trackId).toBe(
      'spotify:track:3X4r1d2VDYjgPYjAEjbEM7',
    );
  });
});
