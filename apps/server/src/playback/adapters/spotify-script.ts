import type { PolledState } from '../end-detector.ts';

/**
 * Talks to the Spotify desktop app through its scripting interface, run with
 * `osascript -l JavaScript -e SPOTIFY_JXA <command> [arg]`.
 *
 * JXA rather than AppleScript: AppleScript loads the app's terms when the script is compiled,
 * which launches Spotify even if the script only wanted to check whether it's running.
 * JXA also hands back numbers as JSON, so there's no locale-dependent decimal comma.
 *
 * Commands: `state`, `play <spotify:track:URI> [pid]`, `pause`, `resume`. Every command returns
 * `{"running":false}` without touching Spotify when it isn't running. `play` also puts Spotify's
 * own volume at full, as the other players play: the Mac's or the sound system's volume sets the
 * level, and Spotify's loudness normalization (on by default) matches the other songs.
 *
 * Spotify comes to the front when it's told to play a track, twice (reading its state, pausing and
 * resuming leave it be), and the party screen's full-screen space slides away for Spotify's
 * window. Given the pid of the app that was in front, `play` gives the front back to it each time,
 * which brings the party screen back. It leaves the front be if Spotify was in front already, or
 * someone switches to another app meanwhile.
 */
export const SPOTIFY_JXA = `
function run(argv) {
  const app = Application('Spotify');
  if (!app.running()) return JSON.stringify({ running: false });
  const cmd = argv[0];
  if (cmd === 'play') {
    if (app.soundVolume() !== 100) app.soundVolume = 100;
    app.playTrack(argv[1]);
    if (argv[2]) giveFrontBack(Number(argv[2]));
  } else if (cmd === 'pause') app.pause();
  else if (cmd === 'resume') app.play();
  if (cmd !== 'state') return JSON.stringify({ running: true });
  const out = { running: true, state: app.playerState(), positionMs: 0, track: null };
  if (out.state !== 'stopped') {
    out.positionMs = Math.round(app.playerPosition() * 1000);
    try {
      const t = app.currentTrack;
      out.track = { id: t.id(), name: t.name(), artist: t.artist(), durationMs: t.duration() };
    } catch (e) {}
  }
  return JSON.stringify(out);
}

function giveFrontBack(pid) {
  ObjC.import('AppKit');
  const isSpotify = (a) => !a.isNil() && ObjC.unwrap(a.bundleIdentifier) === 'com.spotify.client';
  const back = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
  if (back.isNil() || isSpotify(back)) return;
  // Spotify takes the front some tens of milliseconds after the command, and again about half a
  // second later: watch for a second after each time.
  const start = Date.now();
  let until = start + 1500;
  let gaveBackAt = -Infinity;
  while (Date.now() < Math.min(until, start + 4000)) {
    // Running the run loop keeps the front app up to date in this script.
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.02));
    // The front changes some tens of milliseconds after it's given back.
    if (isSpotify($.NSWorkspace.sharedWorkspace.frontmostApplication) && Date.now() - gaveBackAt > 250) {
      back.activateWithOptions(0);
      gaveBackAt = Date.now();
      until = gaveBackAt + 1000;
    }
  }
}`;

export interface SpotifyTrack {
  /** A URI such as spotify:track:ID or spotify:ad:ID. */
  id: string;
  name: string;
  artist: string;
  durationMs: number | null;
}

export interface SpotifyState {
  running: boolean;
  playing: boolean;
  positionMs: number;
  track: SpotifyTrack | null;
}

export function parseSpotifyState(stdout: string): SpotifyState {
  const raw = JSON.parse(stdout) as {
    running?: boolean;
    state?: string;
    positionMs?: number;
    track?: { id?: string; name?: string; artist?: string; durationMs?: number } | null;
  };
  const t = raw.track;
  return {
    running: raw.running === true,
    playing: raw.state === 'playing',
    positionMs: typeof raw.positionMs === 'number' && raw.positionMs > 0 ? raw.positionMs : 0,
    track:
      t && typeof t.id === 'string'
        ? {
            id: t.id,
            name: t.name ?? '',
            artist: t.artist ?? '',
            // Spotify's dictionary says seconds, but the app reports milliseconds.
            durationMs: typeof t.durationMs === 'number' && t.durationMs > 0 ? t.durationMs : null,
          }
        : null,
  };
}

/**
 * Free accounts get ads between songs; they show up as the current "track" with a
 * spotify:ad: URI. Anything else that isn't a song or episode is treated as an ad too.
 */
export function isAd(track: SpotifyTrack | null): boolean {
  return track !== null && !/^spotify:(track|episode|local):/.test(track.id);
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * Whether Spotify is playing the song we asked for. Besides the id, accepts the same title and
 * artist: Spotify can swap in another copy of a song (another id) that is playable in the
 * account's country.
 */
export function isWantedTrack(
  track: SpotifyTrack | null,
  wanted: { trackId: string; title: string; artist: string | null },
): boolean {
  if (!track) return false;
  if (track.id === `spotify:track:${wanted.trackId}`) return true;
  if (!track.id.startsWith('spotify:track:') || norm(track.name) !== norm(wanted.title)) return false;
  if (!wanted.artist || !track.artist) return true;
  const [a, b] = [norm(track.artist), norm(wanted.artist)];
  return a.includes(b) || b.includes(a);
}

/** Converts a Spotify sample into what the end detector expects, with our track as `wanted.trackId`. */
export function toPolledState(
  s: SpotifyState,
  wanted: { trackId: string; title: string; artist: string | null },
): PolledState {
  return {
    trackId: isWantedTrack(s.track, wanted) ? wanted.trackId : (s.track?.id ?? null),
    playing: s.playing,
    positionMs: s.positionMs,
    durationMs: s.track?.durationMs ?? null,
  };
}
