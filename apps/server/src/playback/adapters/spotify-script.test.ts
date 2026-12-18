import { describe, expect, it } from 'vitest';
import { isAd, isWantedTrack, parseSpotifyState, SPOTIFY_JXA, toPolledState } from './spotify-script.ts';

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

/**
 * Runs SPOTIFY_JXA against a stand-in for Spotify's scripting interface, which reads a property by
 * calling it (`app.soundVolume()`) and sets it by assigning (`app.soundVolume = 100`).
 */
function fakeSpotify(volume: number) {
  const calls: string[] = [];
  const app = {
    running: () => true,
    playTrack: (uri: string) => calls.push(`play ${uri}`),
    pause: () => calls.push('pause'),
    play: () => calls.push('resume'),
  };
  Object.defineProperty(app, 'soundVolume', {
    get: () => () => volume,
    set: (v: number) => {
      volume = v;
      calls.push(`volume ${v}`);
    },
  });
  const run = new Function('Application', `${SPOTIFY_JXA}; return run;`)(() => app) as (argv: string[]) => string;
  return { run, calls };
}

describe('SPOTIFY_JXA', () => {
  it('turns Spotify up to full before it plays a song', () => {
    const spotify = fakeSpotify(15);
    expect(JSON.parse(spotify.run(['play', 'spotify:track:abc']))).toEqual({ running: true });
    expect(spotify.calls).toEqual(['volume 100', 'play spotify:track:abc']);
  });

  it('leaves the volume alone when it’s full already, and when pausing or resuming', () => {
    const spotify = fakeSpotify(100);
    spotify.run(['play', 'spotify:track:abc']);
    const quiet = fakeSpotify(40);
    quiet.run(['pause']);
    quiet.run(['resume']);
    expect([...spotify.calls, ...quiet.calls]).toEqual(['play spotify:track:abc', 'pause', 'resume']);
  });
});

const SPOTIFY = 1;
const KIOSK = 2;
const TERMINAL = 3;

/**
 * Runs SPOTIFY_JXA's `play` against stand-ins for Spotify and the Mac's apps, on a clock that the
 * script's waits move along. Spotify takes the front at the given times (ms after the command),
 * and an app it's given back to gets it 30 ms later, as on a real Mac.
 */
function playOnFakeMac(inFront: number, spotifyTakesFrontAt: number[], arg: string = String(inFront)) {
  const bundles: Record<number, string> = { [SPOTIFY]: 'com.spotify.client', [KIOSK]: 'com.google.Chrome', [TERMINAL]: 'com.googlecode.iterm2' };
  let clock = 0;
  let front = inFront;
  let arriving: { pid: number; at: number } | null = null;
  const takes = [...spotifyTakesFrontAt];
  const gaveBack: string[] = [];
  const runningApp = (pid: number) => ({
    isNil: () => !(pid in bundles),
    bundleIdentifier: bundles[pid],
    activateWithOptions: () => {
      gaveBack.push(`${clock} ms`);
      arriving = { pid, at: clock + 30 };
      return true;
    },
  });
  const $ = {
    NSRunningApplication: { runningApplicationWithProcessIdentifier: runningApp },
    NSWorkspace: {
      sharedWorkspace: {
        get frontmostApplication() {
          return runningApp(front);
        },
      },
    },
    NSDate: { dateWithTimeIntervalSinceNow: (s: number) => s },
    NSRunLoop: {
      currentRunLoop: {
        runUntilDate: (s: number) => {
          clock += s * 1000;
          if (arriving && clock >= arriving.at) {
            front = arriving.pid;
            arriving = null;
          }
          while (takes.length > 0 && takes[0]! <= clock) {
            takes.shift();
            front = SPOTIFY;
          }
        },
      },
    },
  };
  const ObjC = { import: () => {}, unwrap: (v: unknown) => v };
  const app = { running: () => true, soundVolume: () => 100, playTrack: () => {} };
  const run = new Function('Application', 'ObjC', '$', 'Date', `${SPOTIFY_JXA}; return run;`)(() => app, ObjC, $, { now: () => clock }) as (
    argv: string[],
  ) => string;
  run(['play', 'spotify:track:abc', arg]);
  return { gaveBack, front, tookMs: Math.round(clock) };
}

describe('SPOTIFY_JXA play, which Spotify answers by coming to the front', () => {
  it('gives the front back each time, and watches for a second after the last', () => {
    // As Spotify 1.3.12 does over a full-screen party screen.
    expect(playOnFakeMac(KIOSK, [140, 580])).toEqual({ gaveBack: ['140 ms', '580 ms'], front: KIOSK, tookMs: 1580 });
  });

  it('leaves the front be when Spotify had it, or no app was given', () => {
    expect(playOnFakeMac(SPOTIFY, [140])).toMatchObject({ gaveBack: [], tookMs: 0 });
    expect(playOnFakeMac(TERMINAL, [140], '')).toMatchObject({ gaveBack: [], tookMs: 0 });
  });

  it('gives up after four seconds if Spotify keeps coming back', () => {
    const always = Array.from({ length: 40 }, (_, i) => 100 + i * 300);
    const { gaveBack, tookMs } = playOnFakeMac(TERMINAL, always);
    expect(tookMs).toBe(4000);
    expect(gaveBack).toEqual(always.filter((t) => t <= 4000).map((t) => `${t} ms`));
  });
});
