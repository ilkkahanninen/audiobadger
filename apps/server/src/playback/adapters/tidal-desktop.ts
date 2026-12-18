import { EventEmitter } from 'node:events';
import { stat } from 'node:fs/promises';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { SourceHealth } from '@badger/shared';
import type { QueueItem } from '../../db/store.ts';
import { run } from '../../media/proc.ts';
import { EndDetector, parseClock, type EndDetectorOptions, type Verdict } from '../end-detector.ts';
import {
  HAS_PLAYER_JS,
  navigateJs,
  PAUSE_BUTTON,
  PLAY_BUTTON,
  READ_CONTROLS_JS,
  READ_STATE_JS,
  TIDAL_PAGE_HOST,
  trackRow,
  VOLUME_BUTTON,
  VOLUME_SLIDER,
  type TidalControls,
  type TidalDomState,
} from './tidal-selectors.ts';
import { describeCheck, judgeTidal, type TidalCheck } from './tidal-check.ts';
import { AdapterUnavailableError, type AdapterEvents, type PlayerAdapter, type ProgressEvent } from './types.ts';

const APP_PATH = '/Applications/TIDAL.app';
const LABEL = 'TIDAL (desktop app)';
const END_OPTIONS: EndDetectorOptions = { nearEndMs: 1000, endedSlackMs: 1500, startTimeoutMs: 15_000 };

interface Session {
  itemId: number;
  trackId: string;
  detector: EndDetector;
  timer: NodeJS.Timeout | null;
}

/**
 * Plays TIDAL tracks in the host's TIDAL desktop app, driven over the Chrome DevTools
 * Protocol. The app must be started with --remote-debugging-port (see relaunch()).
 *
 * Its health includes a check that AudioBadger can still start TIDAL's songs and follow them
 * (tidal-check.ts), made when TIDAL connects or its version changes, and on recheck().
 */
export class TidalDesktopAdapter extends EventEmitter<AdapterEvents> implements PlayerAdapter {
  readonly kind = 'tidal' as const;
  private browser: Browser | null = null;
  private page: Page | null = null;
  private connecting: Promise<Page> | null = null;
  private session: Session | null = null;
  /** The last complete check, and the TIDAL version it was made with. */
  private checked: { version: string | undefined; result: TidalCheck } | null = null;
  private checking: Promise<TidalCheck> | null = null;
  /** Opening a page in TIDAL (starting a song, the check) happens one at a time. */
  private pageLock: Promise<unknown> = Promise.resolve();

  /** `lengthOf` gives a track's length in TIDAL's catalog (TIDAL search), to check the one TIDAL shows against. */
  constructor(
    private readonly settings: () => { tidalEnabled: boolean; tidalDebugPort: number; roonEnabled?: boolean; youtubeFallback?: boolean },
    private readonly lengthOf: (trackId: string) => Promise<number | null> = async () => null,
  ) {
    super();
  }

  private get port(): number {
    return this.settings().tidalDebugPort;
  }

  async health(): Promise<SourceHealth> {
    const base = { id: 'tidal' as const, label: LABEL, incognito: 'unsupported' as const };
    if (!this.settings().tidalEnabled) {
      const via = this.settings().roonEnabled ? 'through Roon' : 'via a YouTube match';
      return { ...base, ok: false, disabled: true, detail: `Turned off in settings. TIDAL links play ${via}.` };
    }
    if (!(await exists(APP_PATH))) return { ...base, ok: false, detail: 'TIDAL app is not installed' };
    if (!(await this.debugPortOpen())) {
      const running = await isRunning();
      return {
        ...base,
        ok: false,
        detail: running
          ? 'TIDAL is running without remote control. Use "Connect TIDAL" to relaunch it.'
          : 'TIDAL is not running. Use "Connect TIDAL" to start it.',
      };
    }
    try {
      const page = await this.connect();
      const loggedIn = (await page.evaluate(HAS_PLAYER_JS)) as boolean;
      if (!loggedIn) return { ...base, ok: false, detail: 'TIDAL is open but not logged in' };
      const version = await this.appVersion();
      const check = await this.check(page, version);
      return { ...base, version, ...describeCheck(check, this.settings().youtubeFallback !== false) };
    } catch (err) {
      return { ...base, ok: false, detail: `Cannot control TIDAL: ${(err as Error).message}` };
    }
  }

  /** Checks TIDAL again at the next health check ("Check again"). */
  recheck(): void {
    this.checked = null;
  }

  /** Quits TIDAL and starts it again with the remote debugging port open. */
  async relaunch(): Promise<void> {
    this.recheck();
    await this.disconnect();
    if (await isRunning()) {
      await run('osascript', ['-e', 'quit app "TIDAL"'], { timeoutMs: 10_000 }).catch(() => {});
      const deadline = Date.now() + 15_000;
      while ((await isRunning()) && Date.now() < deadline) await sleep(250);
      if (await isRunning()) throw new AdapterUnavailableError('TIDAL did not quit; close it manually and retry.');
    }
    await run('open', ['-a', 'TIDAL', '--args', `--remote-debugging-port=${this.port}`]);
    const deadline = Date.now() + 30_000;
    while (!(await this.debugPortOpen())) {
      if (Date.now() > deadline) throw new AdapterUnavailableError('TIDAL started but remote control did not open.');
      await sleep(500);
    }
    // Give the web app a moment to render its player.
    const page = await this.connect();
    await page.waitForSelector('[data-test="footer-player"]', { timeout: 30_000 }).catch(() => {});
  }

  async play(item: QueueItem): Promise<void> {
    const trackId = item.playRef;
    if (!trackId) throw new AdapterUnavailableError('Item has no TIDAL track id.');
    if (!this.settings().tidalEnabled) throw new AdapterUnavailableError('TIDAL is disabled.');
    this.endSession();
    const page = await this.connect();
    await this.fullVolume(page).catch(() =>
      this.emit('notice', { itemId: item.id, message: 'AudioBadger couldn’t turn TIDAL’s volume up to full, so this song may sound quieter than others.' }),
    );

    await this.onPage(async () => {
      await page.evaluate(navigateJs(`/track/${trackId}`));
      const row = page.locator(trackRow(trackId)).first();
      await row.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {
        throw new Error('Track not found in TIDAL (unavailable in this region or subscription?)');
      });
      await row.scrollIntoViewIfNeeded();
      await row.dblclick({ position: { x: 200, y: 10 } });
    });

    const session: Session = {
      itemId: item.id,
      trackId,
      detector: new EndDetector(trackId, Date.now(), END_OPTIONS),
      timer: null,
    };
    this.session = session;

    // Wait until TIDAL reports our track playing.
    const deadline = Date.now() + 15_000;
    for (;;) {
      const verdict = await this.poll(session);
      if (session !== this.session) throw new Error('Playback was replaced');
      if (session.detector.hasStarted) break;
      if (verdict === 'start-timeout' || Date.now() > deadline) {
        this.endSession();
        throw new Error('TIDAL did not start playing the track');
      }
      await sleep(250);
    }
    this.schedule(session);
  }

  async adopt(item: QueueItem): Promise<ProgressEvent | null> {
    const trackId = item.playRef;
    if (!trackId || !this.settings().tidalEnabled || !(await this.debugPortOpen())) return null;
    const page = await this.connect();
    const s = (await page.evaluate(READ_STATE_JS)) as TidalDomState;
    if (s.trackId !== trackId) return null;
    const positionMs = parseClock(s.current) ?? 0;
    const durationMs = parseClock(s.duration);
    const session: Session = { itemId: item.id, trackId, detector: new EndDetector(trackId, Date.now(), END_OPTIONS).alreadyStarted(), timer: null };
    // At its end, it's over: TIDAL is paused there (stop()) rather than going on to the album's next song.
    const verdict = session.detector.update({ trackId: s.trackId, playing: s.playing, positionMs, durationMs }, Date.now());
    if (verdict !== 'playing' && verdict !== 'paused') return null;
    this.endSession();
    this.session = session;
    this.lastPositionMs = positionMs;
    this.lastDurationMs = durationMs;
    this.schedule(session);
    return { itemId: item.id, positionMs, durationMs, playing: verdict === 'playing' };
  }

  async pause(): Promise<void> {
    await this.click(PAUSE_BUTTON);
  }

  async resume(): Promise<void> {
    await this.click(PLAY_BUTTON);
  }

  async stop(): Promise<void> {
    this.endSession();
    await this.click(PAUSE_BUTTON);
  }

  async dispose(): Promise<void> {
    this.endSession();
    await this.disconnect();
  }

  // ---------- internals ----------

  private schedule(session: Session): void {
    if (session !== this.session) return;
    const remaining = this.lastDurationMs !== null ? this.lastDurationMs - this.lastPositionMs : Infinity;
    const delay = remaining < 5_000 ? 250 : 1000;
    session.timer = setTimeout(() => {
      void this.poll(session)
        .then((verdict) => this.handleVerdict(session, verdict))
        .catch((error: Error) => {
          if (session !== this.session) return;
          this.endSession();
          this.emit('error', { itemId: session.itemId, error });
        });
    }, delay);
  }

  private lastPositionMs = 0;
  private lastDurationMs: number | null = null;

  private async poll(session: Session): Promise<Verdict> {
    const page = await this.connect();
    const s = (await page.evaluate(READ_STATE_JS)) as TidalDomState;
    const positionMs = parseClock(s.current) ?? 0;
    const durationMs = parseClock(s.duration);
    this.lastPositionMs = positionMs;
    this.lastDurationMs = durationMs;
    const verdict = session.detector.update({ trackId: s.trackId, playing: s.playing, positionMs, durationMs }, Date.now());
    if (verdict === 'playing' || verdict === 'paused') {
      this.emit('progress', { itemId: session.itemId, positionMs, durationMs, playing: verdict === 'playing' });
    }
    return verdict;
  }

  private async handleVerdict(session: Session, verdict: Verdict): Promise<void> {
    if (session !== this.session) return;
    switch (verdict) {
      case 'end-now':
        this.endSession();
        await this.click(PAUSE_BUTTON);
        this.emit('ended', { itemId: session.itemId });
        return;
      case 'ended':
        this.endSession();
        this.emit('ended', { itemId: session.itemId });
        return;
      case 'start-timeout':
        this.endSession();
        this.emit('error', { itemId: session.itemId, error: new Error('TIDAL stopped responding') });
        return;
      default:
        this.schedule(session);
    }
  }

  /**
   * Turns TIDAL's own volume up to full (and off mute), as the other players play: the Mac's or
   * the sound system's volume sets the level, and TIDAL's loudness normalization (on by default)
   * matches the other songs. Through the volume slider, as someone would: it shows on hover.
   */
  private async fullVolume(page: Page): Promise<void> {
    const button = page.locator(VOLUME_BUTTON).first();
    if ((await button.getAttribute('aria-checked', { timeout: 5000 })) === 'false') await button.click({ timeout: 5000 });
    await button.hover({ timeout: 5000 });
    try {
      const slider = page.locator(VOLUME_SLIDER).first();
      await slider.waitFor({ state: 'visible', timeout: 3000 });
      if ((await slider.inputValue()) !== '100') {
        await slider.focus();
        await slider.press('End');
      }
      const volume = await slider.inputValue();
      if (volume !== '100') throw new Error(`TIDAL's volume stayed at ${volume}`);
    } finally {
      // Away from the button, so the slider hides again.
      await page.mouse.move(0, 0).catch(() => {});
    }
  }

  /** The check, made once per connection and TIDAL version while it finds a song to check with. */
  private async check(page: Page, version: string | undefined): Promise<TidalCheck> {
    if (this.checked && this.checked.version === version) return this.checked.result;
    this.checking ??= this.checkNow(page)
      .then((result) => {
        if (result.complete) this.checked = { version, result };
        return result;
      })
      .finally(() => (this.checking = null));
    return this.checking;
  }

  /**
   * Reads TIDAL's player, and opens the album page of its song, as starting a song does, to find
   * the song's row and read the player there. Nothing plays. While AudioBadger plays a TIDAL song,
   * that page is open already, and the song started, so the player is only read.
   */
  private async checkNow(page: Page): Promise<TidalCheck> {
    const player = (await page.evaluate(READ_STATE_JS)) as TidalDomState;
    const controls = (await page.evaluate(READ_CONTROLS_JS)) as TidalControls;
    const trackId = player.trackId;
    if (!trackId) return judgeTidal({ player, controls, album: null, catalogMs: null });
    const catalogMs = await this.lengthOf(trackId).catch(() => null);
    const album = await this.onPage(async () => {
      if (this.session) return null;
      await page.evaluate(navigateJs(`/track/${trackId}`));
      const rowFound = await page
        .locator(trackRow(trackId))
        .first()
        .waitFor({ state: 'visible', timeout: 15_000 })
        .then(
          () => true,
          () => false,
        );
      const there = (await page.evaluate(READ_STATE_JS)) as TidalDomState;
      // Back to the page the host had open.
      await page.evaluate('history.back()');
      return { rowFound, player: there };
    });
    return judgeTidal({ player, controls, album, catalogMs });
  }

  /** Runs `fn`, which opens a page in TIDAL, after any other that does. */
  private onPage<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.pageLock.then(fn, fn);
    this.pageLock = result.catch(() => {});
    return result;
  }

  private endSession(): void {
    if (this.session?.timer) clearTimeout(this.session.timer);
    this.session = null;
  }

  private async click(selector: string): Promise<void> {
    const page = this.page;
    if (!page) return;
    const el = page.locator(selector).first();
    if (await el.isVisible().catch(() => false)) await el.click({ timeout: 5000 }).catch(() => {});
  }

  private async connect(): Promise<Page> {
    if (this.page && !this.page.isClosed() && this.browser?.isConnected()) return this.page;
    this.connecting ??= (async () => {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${this.port}`, { timeout: 10_000 });
      const page = browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => p.url().includes(TIDAL_PAGE_HOST));
      if (!page) {
        await browser.close().catch(() => {});
        throw new AdapterUnavailableError('TIDAL window not found');
      }
      browser.on('disconnected', () => {
        if (this.browser === browser) {
          // TIDAL quit, and may come back updated.
          this.checked = null;
          this.browser = null;
          this.page = null;
          const s = this.session;
          this.endSession();
          if (s) this.emit('error', { itemId: s.itemId, error: new Error('Lost connection to TIDAL') });
        }
      });
      this.browser = browser;
      this.page = page;
      return page;
    })().finally(() => (this.connecting = null));
    return this.connecting;
  }

  private async disconnect(): Promise<void> {
    const browser = this.browser;
    this.browser = null;
    this.page = null;
    // For connectOverCDP, close() only disconnects; it does not quit the app.
    await browser?.close().catch(() => {});
  }

  private async debugPortOpen(): Promise<boolean> {
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}/json/version`, { signal: AbortSignal.timeout(2000) });
      return res.ok;
    } catch {
      return false;
    }
  }

  private async appVersion(): Promise<string | undefined> {
    try {
      const { stdout } = await run('defaults', ['read', `${APP_PATH}/Contents/Info.plist`, 'CFBundleShortVersionString']);
      return stdout.trim();
    } catch {
      return undefined;
    }
  }
}

async function isRunning(): Promise<boolean> {
  try {
    await run('pgrep', ['-f', `${APP_PATH}/Contents/MacOS/TIDAL`]);
    return true;
  } catch {
    return false;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
