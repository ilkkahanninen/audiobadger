/** A sample of a polled external player (Spotify/TIDAL app). */
export interface PolledState {
  trackId: string | null;
  playing: boolean;
  positionMs: number;
  durationMs: number | null;
}

export type Verdict =
  /** Our track hasn't started yet. */
  | 'waiting'
  /** Never started within the start timeout. */
  | 'start-timeout'
  | 'playing'
  /** Paused by someone else (e.g. in the app's own UI). */
  | 'paused'
  /** Track finished on its own; nothing else is playing. */
  | 'ended'
  /** Track is at its very end or the app moved on to another track: pause now, then treat as ended. */
  | 'end-now';

export interface EndDetectorOptions {
  /** Pause proactively when this close to the end (prevents autoplay of the next track). */
  nearEndMs: number;
  /** A stop/pause this close to the end counts as the track having ended. */
  endedSlackMs: number;
  startTimeoutMs: number;
}

export const DEFAULT_END_OPTIONS: EndDetectorOptions = {
  nearEndMs: 700,
  endedSlackMs: 1500,
  startTimeoutMs: 15_000,
};

/**
 * Decides, from successive polls of an external player, when the track we started has ended.
 * Pure state machine; adapters feed it samples and act on the verdict.
 */
export class EndDetector {
  private started = false;
  private finished = false;
  private lastPositionMs = 0;
  private durationMs: number | null = null;

  constructor(
    private readonly expectedTrackId: string,
    private readonly startedAt: number,
    private readonly opts: EndDetectorOptions = DEFAULT_END_OPTIONS,
  ) {}

  get hasStarted(): boolean {
    return this.started;
  }

  /** For a track that was already playing when watching began: after a restart, say. */
  alreadyStarted(): this {
    this.started = true;
    return this;
  }

  update(s: PolledState, now: number): Verdict {
    if (this.finished) return 'ended';

    if (!this.started) {
      if (s.trackId === this.expectedTrackId && s.playing) {
        this.started = true;
      } else if (now - this.startedAt > this.opts.startTimeoutMs) {
        return 'start-timeout';
      } else {
        return 'waiting';
      }
    }

    if (s.trackId !== this.expectedTrackId) {
      // The app moved on (autoplay / next in album) or something else was started.
      return this.finish('end-now');
    }

    if (s.durationMs) this.durationMs = s.durationMs;
    const duration = this.durationMs;

    if (s.playing) {
      // Position jumping back to ~0 after being near the end means the track repeated.
      const wrapped = duration !== null && this.lastPositionMs >= duration - 5_000 && s.positionMs < 2_000;
      this.lastPositionMs = s.positionMs;
      if (wrapped) return this.finish('end-now');
      if (duration !== null && s.positionMs >= duration - this.opts.nearEndMs) return this.finish('end-now');
      return 'playing';
    }

    // Not playing.
    const pos = Math.max(s.positionMs, this.lastPositionMs);
    if (duration !== null && pos >= duration - this.opts.endedSlackMs) return this.finish('ended');
    if (duration !== null && s.positionMs === 0 && this.lastPositionMs >= duration - 5_000) return this.finish('ended');
    this.lastPositionMs = s.positionMs;
    return 'paused';
  }

  private finish(v: 'ended' | 'end-now'): Verdict {
    this.finished = true;
    return v;
  }
}

/** Parses "m:ss" / "h:mm:ss" into milliseconds. */
export function parseClock(text: string | null | undefined): number | null {
  if (!text) return null;
  const parts = text.trim().split(':').map(Number);
  if (parts.length < 2 || parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0) * 1000;
}
