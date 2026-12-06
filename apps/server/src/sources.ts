import { EventEmitter } from 'node:events';
import type { SourceHealth } from '@badger/shared';
import type { YtDlp } from './media/ytdlp.ts';
/** Anything whose state is shown under "Music sources": the players, and TIDAL search. */
export interface HealthSource {
  health(): Promise<SourceHealth>;
}

/** Periodically checks every playback source and caches the result for the host UI and the queue. */
export class SourceMonitor extends EventEmitter<{ changed: [] }> {
  private latest: SourceHealth[] = [];
  private timer: NodeJS.Timeout | null = null;
  private refreshing: Promise<SourceHealth[]> | null = null;
  private queued: Promise<SourceHealth[]> | null = null;

  constructor(
    private readonly ytdlp: YtDlp,
    private readonly adapters: HealthSource[],
  ) {
    super();
  }

  start(intervalMs = 15_000): void {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  get current(): SourceHealth[] {
    return this.latest;
  }

  isOk(id: SourceHealth['id']): boolean {
    return this.latest.find((s) => s.id === id)?.ok ?? false;
  }

  refresh(): Promise<SourceHealth[]> {
    // Asked for during another check (e.g. right after a settings change): check again after it,
    // so the result reflects the change.
    if (this.refreshing) {
      this.queued ??= this.refreshing.then(() => {
        this.queued = null;
        return this.refresh();
      });
      return this.queued;
    }
    this.refreshing = (async () => {
      const [ytVersion, ...adapterHealth] = await Promise.all([
        this.ytdlp.version(),
        ...this.adapters.map((a) => a.health()),
      ]);
      const yt: SourceHealth = ytVersion
        ? { id: 'ytdlp', label: 'yt-dlp (YouTube, SoundCloud, …)', ok: true, detail: 'Ready (no cookies)', version: ytVersion, incognito: 'on' }
        : { id: 'ytdlp', label: 'yt-dlp (YouTube, SoundCloud, …)', ok: false, detail: 'yt-dlp not found — use "Update yt-dlp" to install it', incognito: 'on' };
      const next = [...adapterHealth, yt];
      const changed = JSON.stringify(next) !== JSON.stringify(this.latest);
      this.latest = next;
      if (changed) this.emit('changed');
      return next;
    })().finally(() => (this.refreshing = null));
    return this.refreshing;
  }
}
