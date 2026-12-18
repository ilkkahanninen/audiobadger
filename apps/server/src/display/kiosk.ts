import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DisplayStatus, ScreenInfo } from '@badger/shared';
import { run } from '../media/proc.ts';
import { listScreens } from '../platform/macos/screens.ts';

/** Chromium-based browsers that support --kiosk, in order of preference. */
const BROWSERS = [
  { name: 'Google Chrome', bin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
  { name: 'Chromium', bin: '/Applications/Chromium.app/Contents/MacOS/Chromium' },
  { name: 'Microsoft Edge', bin: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
  { name: 'Brave Browser', bin: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser' },
];

/** If the kiosk dies this many times within a minute, stop reopening it. */
const MAX_RESTARTS_PER_MINUTE = 5;
const RESTART_DELAY_MS = 1500;
/** Relaunch if the kiosk page hasn't been connected for this long (window closed, page crashed). */
const PAGE_MISSING_MS = 20_000;

interface Logger {
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
}

export interface KioskOptions {
  url: string;
  screen: ScreenInfo | null;
}

/**
 * Shows the display page full screen in a locked-down browser window (kiosk mode).
 * Uses its own browser profile so it never touches the host's normal browser.
 * If someone quits it, it is reopened until the host closes it from the host view.
 *
 * It stays open while AudioBadger restarts: the browser runs in a process group of its own, so
 * Ctrl-C in AudioBadger's terminal doesn't reach it, and AudioBadger leaves it open when it stops
 * (detach). On starting, AudioBadger takes it over again (resume); its page reconnects by itself.
 */
export class KioskDisplay extends EventEmitter<{ changed: [] }> {
  private proc: ChildProcess | null = null;
  private keepAwake: ChildProcess | null = null;
  private wanted: KioskOptions | null = null;
  private restarts: number[] = [];
  private restartTimer: NodeJS.Timeout | null = null;
  private screens: ScreenInfo[] = [];
  private error: string | null = null;
  private pageSockets = 0;
  /** When the kiosk page was last seen connected, or when it was launched. */
  private pageSeenAt = 0;
  private watchdog: NodeJS.Timeout | null = null;
  private readonly profileDir: string;
  /** Where the party screen is open, while it is: for the next run to take it over. */
  private readonly savedPath: string;

  constructor(
    dataDir: string,
    private readonly log: Logger,
    private readonly browsers = BROWSERS,
  ) {
    super();
    this.profileDir = join(dataDir, 'display-browser');
    this.savedPath = join(dataDir, 'display.json');
  }

  get browser(): { name: string; bin: string } | null {
    return this.browsers.find((b) => existsSync(b.bin)) ?? null;
  }

  async refreshScreens(): Promise<ScreenInfo[]> {
    this.screens = await listScreens();
    return this.screens;
  }

  status(): DisplayStatus {
    return {
      browser: this.browser?.name ?? null,
      running: this.wanted !== null,
      connected: this.wanted !== null && this.pageSockets > 0,
      screen: this.wanted ? (this.wanted.screen?.name ?? 'Main screen') : null,
      screens: this.screens,
      error: this.error,
    };
  }

  /** Called when the kiosk page connects (+1) or disconnects (-1). */
  pageConnection(delta: 1 | -1): void {
    this.pageSockets = Math.max(0, this.pageSockets + delta);
    this.pageSeenAt = Date.now();
    this.emit('changed');
  }

  async open(opts: { url: string; screenId?: number }): Promise<void> {
    if (!this.browser) {
      throw new Error('Kiosk mode needs Google Chrome, Chromium, Edge or Brave. Open the display in any browser instead.');
    }
    const screens = await this.refreshScreens();
    const screen = screens.find((s) => s.id === opts.screenId) ?? screens[0] ?? null;
    await this.close();
    this.wanted = { url: opts.url, screen };
    this.restarts = [];
    this.error = null;
    await this.killStrays();
    this.launch();
    this.watchdog = setInterval(() => this.checkPage(), 5000);
    this.save();
    this.emit('changed');
  }

  /** On starting: takes over the party screen a previous run left open. */
  async resume(): Promise<void> {
    let saved: KioskOptions;
    try {
      saved = JSON.parse(readFileSync(this.savedPath, 'utf8')) as KioskOptions;
    } catch {
      return;
    }
    if (this.wanted || typeof saved?.url !== 'string') return;
    if (!(await this.running())) {
      this.forget();
      return;
    }
    this.wanted = { url: saved.url, screen: saved.screen ?? null };
    this.pageSeenAt = Date.now();
    this.watchdog = setInterval(() => this.checkPage(), 5000);
    this.log.info({ screen: this.wanted.screen?.name }, 'took over the party screen');
    this.emit('changed');
  }

  /** On stopping: leaves the party screen open, for the next run to take over (resume). */
  detach(): void {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.proc = null;
    this.keepAwake = null;
  }

  async close(): Promise<void> {
    const wasOpen = this.wanted !== null;
    this.wanted = null;
    this.forget();
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    const proc = this.proc;
    this.proc = null;
    this.keepAwake?.kill();
    this.keepAwake = null;
    if (proc && proc.exitCode === null) {
      proc.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          proc.kill('SIGKILL');
          resolve();
        }, 3000);
        proc.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    } else if (wasOpen) {
      // Taken over from a previous run (resume): this run didn't start it.
      await this.killStrays();
    }
    if (wasOpen) this.emit('changed');
  }

  private launch(): void {
    this.restartTimer = null;
    const opts = this.wanted;
    const browser = this.browser;
    if (!opts || !browser) return;
    const args = [
      `--user-data-dir=${this.profileDir}`,
      '--kiosk',
      '--incognito',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-pinch',
      '--overscroll-history-navigation=0',
      '--disable-features=Translate,TranslateUI,MediaRouter,GlobalMediaControls,HistoryEmbeddings',
      '--noerrdialogs',
      '--disable-session-crashed-bubble',
      '--hide-crash-restore-bubble',
      '--disable-infobars',
      '--deny-permission-prompts',
      '--password-store=basic',
    ];
    if (opts.screen) {
      // Kiosk goes full screen on whichever screen the window opens on.
      args.push(`--window-position=${opts.screen.x + 50},${opts.screen.y + 50}`, '--window-size=800,600');
    }
    args.push(opts.url);

    // A process group of its own: Ctrl-C in AudioBadger's terminal reaches the whole group.
    const proc = spawn(browser.bin, args, { stdio: 'ignore', detached: true });
    this.proc = proc;
    this.pageSeenAt = Date.now();
    this.log.info({ browser: browser.name, screen: opts.screen?.name }, 'display opened');

    // Keep the screen from sleeping for as long as the display is up.
    if (proc.pid) {
      this.keepAwake = spawn('caffeinate', ['-d', '-i', '-w', String(proc.pid)], { stdio: 'ignore', detached: true });
      this.keepAwake.on('error', () => {});
    }

    proc.on('error', (err) => this.log.warn({ err: err.message }, 'display browser failed to start'));
    proc.on('exit', (code) => {
      if (this.proc !== proc) return;
      this.proc = null;
      if (!this.wanted) return;
      const now = Date.now();
      this.restarts = this.restarts.filter((t) => now - t < 60_000);
      if (this.restarts.length >= MAX_RESTARTS_PER_MINUTE) {
        this.log.warn({ code }, 'display keeps closing; giving up');
        this.error = 'The party screen kept closing, so it was not reopened. Open it again to retry.';
        void this.close();
        return;
      }
      this.restarts.push(now);
      this.log.info({ code }, 'display was closed; reopening');
      this.restartTimer = setTimeout(() => this.launch(), RESTART_DELAY_MS);
    });
  }

  /**
   * Closing the kiosk window (Cmd+W) can leave the browser running with nothing on screen.
   * The page's WebSocket tells us whether it's really showing; if not, restart the browser.
   */
  private checkPage(): void {
    const proc = this.proc;
    if (!this.wanted || this.pageSockets > 0) return;
    if (Date.now() - this.pageSeenAt < PAGE_MISSING_MS) return;
    this.log.info({}, 'party screen page is gone; restarting the browser');
    this.pageSeenAt = Date.now();
    if (proc) {
      proc.kill('SIGTERM'); // the exit handler relaunches it
    } else if (!this.restartTimer) {
      // Taken over from a previous run (resume), so its exit isn't heard: start it over.
      void this.killStrays().then(() => {
        if (this.wanted && !this.proc) this.launch();
      });
    }
  }

  private save(): void {
    try {
      writeFileSync(this.savedPath, JSON.stringify(this.wanted));
    } catch (err) {
      this.log.warn({ err: (err as Error).message }, 'could not write down where the party screen is');
    }
  }

  private forget(): void {
    rmSync(this.savedPath, { force: true });
  }

  /** Whether a browser with the party screen's profile runs, from this run or one before. */
  private async running(): Promise<boolean> {
    try {
      await run('pgrep', ['-f', '--', `--user-data-dir=${this.profileDir}`]);
      return true;
    } catch {
      return false;
    }
  }

  /** A kiosk left over from a previous run would swallow our launch, so close it first. */
  private async killStrays(): Promise<void> {
    await run('pkill', ['-f', '--', `--user-data-dir=${this.profileDir}`]).catch(() => {});
    for (let i = 0; i < 20; i++) {
      try {
        await run('pgrep', ['-f', '--', `--user-data-dir=${this.profileDir}`]);
        await new Promise((r) => setTimeout(r, 150));
      } catch {
        return; // none left
      }
    }
  }
}
