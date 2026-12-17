import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { EndDetector, parseClock } from '../end-detector.ts';
import { READ_STATE_JS, type TidalDomState } from './tidal-selectors.ts';

/** Just enough of a DOM for READ_STATE_JS: elements found by `[data-test="…"]`, in document order. */
class El {
  readonly children: El[];
  readonly textContent: string;
  constructor(
    readonly attrs: Record<string, string>,
    children: (El | string)[] = [],
  ) {
    this.children = children.filter((c): c is El => c instanceof El);
    this.textContent = children.map((c) => (c instanceof El ? c.textContent : c)).join('');
  }
  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }
  querySelector(selector: string): El | null {
    const want = /^\[data-test="([^"]+)"\]$/.exec(selector)?.[1];
    if (!want) throw new Error(`The model has no selector ${selector}`);
    for (const child of this.children) {
      if (child.attrs['data-test'] === want) return child;
      const inside = child.querySelector(selector);
      if (inside) return inside;
    }
    return null;
  }
}

const el = (dataTest: string, children: (El | string)[] = [], attrs: Record<string, string> = {}) =>
  new El({ 'data-test': dataTest, ...attrs }, children);

/** The footer player as TIDAL 2.49.0 has it. */
const footer = (trackId: string, current: string, duration: string) =>
  el('footer-player', [
    el('track-info', [el('footer-track-title', ['Make A Move']), el('footer-artist-name', ['PeelingFlesh'])], {
      'data-track--content-id': trackId,
    }),
    el('current-time', [current]),
    el('duration', [duration]),
  ], { 'data-test-playback-state': 'PLAYING' });

/**
 * A track's page, which TIDAL shows as its album's page: the track list, with each song's
 * duration, comes before the footer.
 */
const albumPage = (rows: [id: string, duration: string][], player: El | null) =>
  new El({}, [
    el('main', rows.map(([id, duration]) => el('tracklist-row', [el('duration', [duration])], { 'data-track-id': id }))),
    ...(player ? [player] : []),
  ]);

const readState = (document: El): TidalDomState => runInNewContext(READ_STATE_JS, { document }) as TidalDomState;

describe('READ_STATE_JS', () => {
  // Tonight's song: the second track of six, 2:13 long, on an album whose first track is 0:44.
  const rows: [string, string][] = [
    ['305514160', '0:44'],
    ['305514161', '2:13'],
    ['305514162', '2:05'],
    ['305514163', '2:37'],
    ['305514164', '2:33'],
    ['305514165', '1:02'],
  ];

  it("reads the playing song's time from the footer, not the album's track list", () => {
    expect(readState(albumPage(rows, footer('305514161', '0:18', '2:13')))).toEqual({
      trackId: '305514161',
      playing: true,
      current: '0:18',
      duration: '2:13',
      title: 'Make A Move',
      artist: 'PeelingFlesh',
    });
  });

  it("doesn't end a song when it passes the length of its album's first track", () => {
    const d = new EndDetector('305514161', 0, { nearEndMs: 1000, endedSlackMs: 1500, startTimeoutMs: 15_000 });
    const poll = (current: string, now: number) => {
      const s = readState(albumPage(rows, footer('305514161', current, '2:13')));
      return d.update({ trackId: s.trackId, playing: s.playing, positionMs: parseClock(s.current) ?? 0, durationMs: parseClock(s.duration) }, now);
    };
    expect(poll('0:00', 0)).toBe('playing');
    expect(poll('0:44', 44_000)).toBe('playing');
    expect(poll('2:11', 131_000)).toBe('playing');
    expect(poll('2:12', 132_000)).toBe('end-now');
  });

  it('reads nothing without the footer player (logged out)', () => {
    expect(readState(albumPage(rows, null))).toEqual({
      trackId: null,
      playing: false,
      current: null,
      duration: null,
      title: null,
      artist: null,
    });
  });
});
