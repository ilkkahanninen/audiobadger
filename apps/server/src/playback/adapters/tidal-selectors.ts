/**
 * DOM hooks into the TIDAL desktop app (desktop.tidal.com, app 2.48.0).
 * Everything that depends on TIDAL's markup lives here, so app updates only touch this file.
 * See docs/spikes.md for how these were found.
 */
export const TIDAL_PAGE_HOST = 'desktop.tidal.com';

export const trackRow = (trackId: string) => `[data-test="tracklist-row"][data-track-id="${trackId}"]`;
export const PAUSE_BUTTON = '[data-test="footer-player"] [data-test="pause"]';
export const PLAY_BUTTON = '[data-test="footer-player"] [data-test="play"]';
/** Mutes and unmutes: `aria-checked="false"` while muted. Hovering it shows VOLUME_SLIDER. */
export const VOLUME_BUTTON = '[data-test="footer-player"] [data-test="volume"]';
/** TIDAL's own volume, 0–100. It's there only while the pointer is over VOLUME_BUTTON, and its label is translated, so it's found by its type. */
export const VOLUME_SLIDER = '[data-test="footer-player"] input[type="range"]';

export interface TidalDomState {
  trackId: string | null;
  playing: boolean;
  current: string | null;
  duration: string | null;
  title: string | null;
  artist: string | null;
}

// In-page scripts are plain strings: functions compiled by tsx/esbuild get `__name()` helpers
// injected, which don't exist inside the TIDAL page when Playwright serializes them.

/**
 * Expression evaluated in the TIDAL page; returns TidalDomState. Everything is read from inside
 * the footer player: a track's page is its album's page, whose track list has a
 * `[data-test="duration"]` for every song ahead of the footer's own.
 */
export const READ_STATE_JS = `(() => {
  const footer = document.querySelector('[data-test="footer-player"]');
  const find = (sel) => (footer ? footer.querySelector('[data-test="' + sel + '"]') : null);
  const info = find('track-info');
  const text = (sel) => {
    const el = find(sel);
    return el && el.textContent ? el.textContent.trim() : null;
  };
  return {
    trackId: info ? info.getAttribute('data-track--content-id') : null,
    playing: !!footer && footer.getAttribute('data-test-playback-state') === 'PLAYING',
    current: text('current-time'),
    duration: text('duration'),
    title: text('footer-track-title'),
    artist: text('footer-artist-name'),
  };
})()`;

export interface TidalControls {
  /** The player's `data-test-playback-state` (PLAYING while it plays), or null without one. */
  playbackState: string | null;
  /** Its play or pause button is there. */
  playButton: boolean;
  /** Its volume button is there. */
  volumeButton: boolean;
}

/** Expression evaluated in the TIDAL page; returns TidalControls: the rest that AudioBadger uses, for checking TIDAL. */
export const READ_CONTROLS_JS = `(() => {
  const footer = document.querySelector('[data-test="footer-player"]');
  return {
    playbackState: footer ? footer.getAttribute('data-test-playback-state') : null,
    playButton: !!document.querySelector(${JSON.stringify(PLAY_BUTTON)}) || !!document.querySelector(${JSON.stringify(PAUSE_BUTTON)}),
    volumeButton: !!document.querySelector(${JSON.stringify(VOLUME_BUTTON)}),
  };
})()`;

/** Expression: is the logged-in player UI present? */
export const HAS_PLAYER_JS = `!!document.querySelector('[data-test="footer-player"]')`;

/** Expression: client-side navigation without reloading the app. */
export function navigateJs(path: string): string {
  return `(() => { history.pushState({}, '', ${JSON.stringify(path)}); dispatchEvent(new PopStateEvent('popstate')); })()`;
}
