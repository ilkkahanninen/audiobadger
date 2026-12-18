import { parseClock } from '../end-detector.ts';
import type { TidalControls, TidalDomState } from './tidal-selectors.ts';

/**
 * Whether AudioBadger can still play TIDAL's songs: start one, and tell which song plays, how
 * long it is and how far it has got, so that it ends on time. A TIDAL update can change the
 * markup AudioBadger reads (tidal-selectors.ts) without a word, so the TIDAL adapter checks it
 * when TIDAL connects or updates, before guests' songs depend on it.
 */
export interface TidalReading {
  /** The player, as AudioBadger reads it. */
  player: TidalDomState;
  controls: TidalControls;
  /**
   * With the song's album page open, as when a song starts: whether its row was found (it's
   * double-clicked to start the song), and the player as read there. Null when not looked at.
   */
  album: { rowFound: boolean; player: TidalDomState } | null;
  /** The song's length in TIDAL's catalog, when TIDAL search is set up. */
  catalogMs: number | null;
}

export interface TidalCheck {
  /** What AudioBadger can't do, each finishing "AudioBadger can't …". Songs may not play right. */
  problems: string[];
  /** Smaller things, as sentences. */
  notes: string[];
  /** There was a song in TIDAL's player to check with. Without one, only the player was checked. */
  complete: boolean;
}

/** Off by more than this, a length is wrong: TIDAL shows whole seconds. */
const LENGTH_SLACK_MS = 2_000;

export function judgeTidal(r: TidalReading): TidalCheck {
  const problems: string[] = [];
  const notes: string[] = [];
  const { player, controls, album } = r;
  if (!player.trackId && !player.title && !player.duration) return { problems, notes, complete: false };

  if (!player.trackId) problems.push('tell which song TIDAL plays');
  if (controls.playbackState === null) problems.push('tell whether TIDAL is playing');
  if (!controls.playButton) problems.push('find TIDAL’s play and pause buttons');
  if (album && !album.rowFound) problems.push('find songs on their albums’ pages, so it can’t start them');

  const lengthMs = parseClock(player.duration);
  const positionMs = parseClock(player.current);
  if (lengthMs === null) problems.push('read a song’s length');
  if (positionMs === null || (lengthMs !== null && positionMs > lengthMs)) problems.push('read how far a song has played');
  if (lengthMs !== null) {
    const onAlbum = album && album.player.trackId === player.trackId ? parseClock(album.player.duration) : lengthMs;
    if (onAlbum !== lengthMs) {
      problems.push('read a song’s length while its album’s page is open, so songs would end at the wrong time');
    } else if (r.catalogMs !== null && Math.abs(r.catalogMs - lengthMs) > LENGTH_SLACK_MS) {
      const title = player.title ? `“${player.title}”` : 'the song in its player';
      problems.push(`read a song’s length: TIDAL shows ${clock(lengthMs)} for ${title}, which is ${clock(r.catalogMs)} long`);
    }
  }
  if (!controls.volumeButton) notes.push('AudioBadger can’t find TIDAL’s volume, so turn it up to full in TIDAL.');
  return { problems, notes, complete: true };
}

/** What the host page says about TIDAL after the check. */
export function describeCheck(check: TidalCheck, youtubeFallback: boolean): { ok: boolean; detail: string } {
  if (check.problems.length > 0) {
    const instead = youtubeFallback ? 'play from YouTube instead' : 'can’t be added';
    return {
      ok: false,
      detail: `AudioBadger can’t ${listOf(check.problems)}. TIDAL may have changed in an update. TIDAL links added now ${instead}.`,
    };
  }
  const detail = check.complete
    ? 'Connected. AudioBadger can start TIDAL’s songs and follow them to their end.'
    : 'Connected. To check that AudioBadger can follow TIDAL’s songs, play any song in TIDAL, then press Check again.';
  return { ok: true, detail: [detail, ...check.notes].join(' ') };
}

/** "a, b and c". */
export function listOf(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

function clock(ms: number): string {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
