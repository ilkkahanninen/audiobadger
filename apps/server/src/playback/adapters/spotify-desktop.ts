import { EventEmitter } from 'node:events';
import { stat } from 'node:fs/promises';
import type { SourceHealth } from '@badger/shared';
import type { QueueItem } from '../../db/store.ts';
import { ProcessError, run } from '../../media/proc.ts';
import { EndDetector, type EndDetectorOptions, type Verdict } from '../end-detector.ts';
import { isAd, parseSpotifyState, SPOTIFY_JXA, toPolledState, type SpotifyState } from './spotify-script.ts';
import { AdapterUnavailableError, type AdapterEvents, type PlayerAdapter, type ProgressEvent } from './types.ts';

const APP_PATH = '/Applications/Spotify.app';
const LABEL = 'Spotify (desktop app)';

const END_OPTIONS: EndDetectorOptions = { nearEndMs: 1000, endedSlackMs: 1500, startTimeoutMs: 15_000 };
/** If our track hasn't started this long after the play command, send it again (e.g. Spotify was still starting up). */
const RESEND_AFTER_MS = 5_000;
/** Longest we wait for ads before our track. Spotify's ads are 15–30 s each, sometimes two in a row. */
const MAX_AD_WAIT_MS = 120_000;

interface Wanted {
  trackId: string;
  title: string;
  artist: string | null;
}

interface Session {
  itemId: number;
  wanted: Wanted;
  detector: EndDetector;
  timer: NodeJS.Timeout | null;
  positionMs: number;
  durationMs: number | null;
}

/**
 * Plays Spotify tracks in the host's Spotify desktop app through its scripting interface
 * (see spotify-script.ts). Works with free accounts, which hear ads between songs.
 */
export class SpotifyDesktopAdapter extends EventEmitter<AdapterEvents> implements PlayerAdapter {
  readonly kind = 'spotify' as const;
  private session: Session | null = null;
  /** Bumped around pause/resume, so polls that overlap one are thrown away. */
  private commandSeq = 0;
  private settling = 0;

  constructor(private readonly settings: () => { spotifyEnabled: boolean; roonEnabled?: boolean }) {
    super();
  }

  async health(): Promise<SourceHealth> {
    const base = { id: 'spotify' as const, label: LABEL, incognito: 'unknown' as const };
    if (!this.settings().spotifyEnabled) {
      const via = this.settings().roonEnabled ? 'through Roon' : 'via a YouTube match';
      return { ...base, ok: false, disabled: true, detail: `Turned off in settings. Spotify links play ${via}.` };
    }
    if (!(await exists(APP_PATH))) return { ...base, ok: false, detail: 'Spotify app is not installed' };
    const version = await this.appVersion();
    try {
      const s = await this.state();
      return s.running
        ? { ...base, ok: true, detail: 'Connected', version, appRunning: true }
        : { ...base, ok: true, detail: 'Not running. AudioBadger starts it when a Spotify song is up.', version, appRunning: false };
    } catch (err) {
      return { ...base, ok: false, detail: describeError(err), version };
    }
  }

  /** Starts Spotify in the background if needed and waits until it accepts commands. */
  async open(): Promise<void> {
    try {
      if ((await this.state()).running) return;
    } catch (err) {
      throw new AdapterUnavailableError(describeError(err));
    }
    if (!(await exists(APP_PATH))) throw new AdapterUnavailableError('Spotify app is not installed.');
    await run('open', ['-g', '-a', APP_PATH]);
    const deadline = Date.now() + 30_000;
    for (;;) {
      let error: unknown = null;
      try {
        if ((await this.state()).running) return;
      } catch (err) {
        error = err;
      }
      if (Date.now() > deadline) throw new AdapterUnavailableError(error ? describeError(error) : 'Spotify did not start.');
      await sleep(500);
    }
  }

  async play(item: QueueItem): Promise<void> {
    const trackId = item.playRef;
    if (!trackId) throw new AdapterUnavailableError('Item has no Spotify track id.');
    if (!this.settings().spotifyEnabled) throw new AdapterUnavailableError('Spotify is disabled.');
    this.endSession();

    const session: Session = {
      itemId: item.id,
      wanted: { trackId, title: item.title, artist: item.artist },
      detector: new EndDetector(trackId, Date.now(), END_OPTIONS),
      timer: null,
      positionMs: 0,
      durationMs: null,
    };
    this.session = session;
    const uri = `spotify:track:${trackId}`;
    try {
      // Spotify jumps in front when it plays a track; the play command gives the front back to this app.
      const front = await frontAppPid();
      await this.open();
      await this.command('play', uri, front);
      let sentAt = Date.now();
      let adShown = false;
      const adDeadline = Date.now() + MAX_AD_WAIT_MS;
      for (;;) {
        await sleep(250);
        if (session !== this.session) throw new Error('Playback was replaced');
        const s = await this.state();
        if (!s.running) throw new Error('Spotify quit');
        if (isAd(s.track)) {
          if (Date.now() > adDeadline) throw new Error('Spotify kept playing ads');
          if (!adShown) this.emit('notice', { itemId: item.id, message: 'Spotify is playing an ad. The song starts after it.' });
          adShown = true;
          // Time out only once the ads are over.
          session.detector = new EndDetector(trackId, Date.now(), END_OPTIONS);
          sentAt = Date.now();
          continue;
        }
        const verdict = this.feed(session, s);
        if (session.detector.hasStarted) break;
        if (verdict === 'start-timeout') throw new Error('Spotify did not start playing the track');
        if (sentAt > 0 && Date.now() - sentAt > RESEND_AFTER_MS) {
          sentAt = 0; // only once
          await this.command('play', uri, await frontAppPid());
        }
      }
      if (adShown) this.emit('notice', { itemId: item.id, message: null });
    } catch (err) {
      // Also when stopped while starting (skipped, say): a play command still on its way would start it.
      if (session === this.session || this.session === null) {
        this.endSession();
        // Don't let the song start later on its own, e.g. after an ad, on top of whatever plays next.
        await this.command('pause').catch(() => {});
      }
      throw err;
    }
    this.schedule(session);
  }

  async adopt(item: QueueItem): Promise<ProgressEvent | null> {
    const trackId = item.playRef;
    if (!trackId || !this.settings().spotifyEnabled) return null;
    // Doesn't start Spotify if it isn't running.
    const s = await this.state();
    if (!s.running) return null;
    const session: Session = {
      itemId: item.id,
      wanted: { trackId, title: item.title, artist: item.artist },
      detector: new EndDetector(trackId, Date.now(), END_OPTIONS).alreadyStarted(),
      timer: null,
      positionMs: 0,
      durationMs: null,
    };
    // At its end, it's over: Spotify is paused there (stop()) rather than going on to the album's next song.
    const verdict = this.feed(session, s);
    if (verdict !== 'playing' && verdict !== 'paused') return null;
    this.endSession();
    this.session = session;
    this.schedule(session);
    return { itemId: item.id, positionMs: session.positionMs, durationMs: session.durationMs, playing: verdict === 'playing' };
  }

  async pause(): Promise<void> {
    await this.setPlaying(false);
  }

  async resume(): Promise<void> {
    await this.setPlaying(true);
  }

  async stop(): Promise<void> {
    this.endSession();
    await this.command('pause');
  }

  async dispose(): Promise<void> {
    this.endSession();
  }

  // ---------- internals ----------

  private schedule(session: Session): void {
    if (session !== this.session) return;
    const remaining = session.durationMs !== null ? session.durationMs - session.positionMs : Infinity;
    const delay = remaining < 5_000 ? 200 : 1000;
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

  /** Returns null when the sample may be from before a pause/resume and was ignored. */
  private async poll(session: Session): Promise<Verdict | null> {
    const seq = this.commandSeq;
    const s = await this.state();
    if (seq !== this.commandSeq || this.settling > 0) return null;
    if (!s.running) throw new Error('Spotify quit');
    return this.feed(session, s);
  }

  /**
   * Pauses or resumes, and waits until Spotify reports it. Spotify keeps reporting the old
   * state for a moment, and a stale "playing" sample would look like someone resumed
   * playback in the Spotify app.
   */
  private async setPlaying(playing: boolean): Promise<void> {
    this.commandSeq++;
    this.settling++;
    try {
      await this.command(playing ? 'resume' : 'pause');
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        const s = await this.state().catch(() => null);
        if (!s?.running || s.playing === playing) break;
        await sleep(100);
      }
    } finally {
      this.settling--;
      this.commandSeq++;
    }
  }

  /** Feeds a sample to the end detector and reports progress. */
  private feed(session: Session, s: SpotifyState): Verdict {
    const polled = toPolledState(s, session.wanted);
    session.positionMs = polled.positionMs;
    if (polled.trackId === session.wanted.trackId && polled.durationMs !== null) session.durationMs = polled.durationMs;
    const verdict = session.detector.update(polled, Date.now());
    if (verdict === 'playing' || verdict === 'paused') {
      this.emit('progress', {
        itemId: session.itemId,
        positionMs: polled.positionMs,
        durationMs: session.durationMs,
        playing: verdict === 'playing',
      });
    }
    return verdict;
  }

  private async handleVerdict(session: Session, verdict: Verdict | null): Promise<void> {
    if (session !== this.session) return;
    switch (verdict) {
      case 'end-now':
        // Spotify carries on with the rest of the album, so pause before it gets there.
        this.endSession();
        await this.command('pause').catch(() => {});
        this.emit('ended', { itemId: session.itemId });
        return;
      case 'ended':
        this.endSession();
        this.emit('ended', { itemId: session.itemId });
        return;
      case 'start-timeout':
        this.endSession();
        this.emit('error', { itemId: session.itemId, error: new Error('Spotify stopped responding') });
        return;
      default:
        this.schedule(session);
    }
  }

  private endSession(): void {
    if (this.session?.timer) clearTimeout(this.session.timer);
    this.session = null;
  }

  private async state(): Promise<SpotifyState> {
    const { stdout } = await run('osascript', ['-l', 'JavaScript', '-e', SPOTIFY_JXA, 'state'], { timeoutMs: 10_000 });
    return parseSpotifyState(stdout);
  }

  /** Sends a command. Does nothing (and doesn't launch Spotify) when Spotify isn't running. */
  private async command(cmd: 'play' | 'pause' | 'resume', ...args: (string | number | null)[]): Promise<void> {
    await run('osascript', ['-l', 'JavaScript', '-e', SPOTIFY_JXA, cmd, ...args.map((a) => String(a ?? ''))], { timeoutMs: 10_000 });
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

/** The process id of the app in front, or null if it can't be told. */
export async function frontAppPid(): Promise<number | null> {
  try {
    const { stdout: front } = await run('lsappinfo', ['front'], { timeoutMs: 2000 });
    const { stdout } = await run('lsappinfo', ['info', '-only', 'pid', front.trim()], { timeoutMs: 2000 });
    const pid = Number(/\bpid\s*=\s*(\d+)/.exec(stdout)?.[1]);
    return pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function describeError(err: unknown): string {
  const message = (err as Error).message;
  if (message.includes('-1743')) {
    return 'macOS is blocking control of Spotify. Allow it in System Settings → Privacy & Security → Automation.';
  }
  if (err instanceof ProcessError && message.includes('timed out')) {
    return 'Spotify did not respond. If macOS is asking whether to allow controlling Spotify, allow it.';
  }
  return `Cannot control Spotify: ${message}`;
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
