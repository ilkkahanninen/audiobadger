import { EventEmitter } from 'node:events';
import type { PlayKind } from '@badger/shared';
import type { QueueItem, Store } from '../db/store.ts';
import type { QueueService } from '../queue/queue-service.ts';
import { selectNext } from '../queue/selector.ts';
import type { PlayerAdapter, ProgressEvent } from './adapters/types.ts';

export type PlaybackState = 'idle' | 'starting' | 'playing' | 'paused';

interface Logger {
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

const PLAYER_NAMES: Record<PlayKind, string> = { file: 'player', tidal: 'TIDAL app', spotify: 'Spotify app' };
const STALL_TIMEOUT_MS = 20_000;
const MAX_START_ATTEMPTS = 10;

/**
 * Owns "what is playing now". Picks the next song with the selector when the current one
 * ends, is skipped or fails, and drives the matching adapter. All transitions run one at
 * a time through a promise chain so overlapping events can't double-advance the queue.
 */
export class PlaybackController extends EventEmitter<{ changed: [] }> {
  state: PlaybackState = 'idle';
  alert: string | null = null;
  current: QueueItem | null = null;
  positionMs = 0;
  durationMs: number | null = null;
  sampledAt = Date.now();

  private adapter: PlayerAdapter | null = null;
  private lastAdapter: PlayerAdapter | null = null;
  private hostPaused = false;
  private lastProgressAt = 0;
  private chain: Promise<void> = Promise.resolve();
  private watchdog: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: Store,
    private readonly adapters: Map<PlayKind, PlayerAdapter>,
    private readonly queue: QueueService,
    private readonly log: Logger,
  ) {
    super();
  }

  init(): void {
    // Anything left "playing" by a previous run counts as played.
    for (const item of this.store.listItems(['playing'])) {
      this.store.updateItem(item.id, { status: 'played', endedAt: Date.now() });
    }
    for (const adapter of new Set(this.adapters.values())) {
      adapter.on('progress', (e) => this.onProgress(adapter, e));
      adapter.on('ended', ({ itemId }) => {
        if (this.isCurrent(adapter, itemId)) this.enqueue(() => this.finishAndAdvance('played'));
      });
      adapter.on('error', ({ itemId, error }) => {
        if (!this.isCurrent(adapter, itemId)) return;
        this.log.warn({ itemId, err: error.message }, 'playback error');
        this.enqueue(() => this.finishAndAdvance('failed', error.message));
      });
      adapter.on('notice', ({ itemId, message }) => {
        if (!this.isCurrent(adapter, itemId)) return;
        this.alert = message;
        this.emit('changed');
      });
    }
    this.watchdog = setInterval(() => this.checkStall(), 5000);
    this.queue.on('changed', () => this.kick());
    this.kick();
  }

  async dispose(): Promise<void> {
    if (this.watchdog) clearInterval(this.watchdog);
    await this.chain;
    for (const adapter of new Set(this.adapters.values())) await adapter.dispose().catch(() => {});
  }

  /** Start playing if idle and something is queued. */
  kick(): void {
    if (this.state === 'idle' && !this.hostPaused) this.enqueue(() => this.advanceIfIdle());
  }

  skip(): Promise<void> {
    return this.enqueue(() => (this.current ? this.finishAndAdvance('skipped') : Promise.resolve()));
  }

  /** The current item was removed by its owner or the host. */
  removeCurrent(): Promise<void> {
    return this.enqueue(() => (this.current ? this.finishAndAdvance('removed') : Promise.resolve()));
  }

  pause(): Promise<void> {
    return this.enqueue(async () => {
      this.hostPaused = true;
      if (this.adapter && this.state === 'playing') {
        await this.adapter.pause();
        this.state = 'paused';
        this.sample(this.estimatedPosition());
      }
      this.emit('changed');
    });
  }

  resume(): Promise<void> {
    return this.enqueue(async () => {
      this.hostPaused = false;
      this.alert = null;
      if (this.adapter && this.current && this.state === 'paused') {
        await this.adapter.resume();
        this.state = 'playing';
        this.lastProgressAt = Date.now();
        this.sample(this.positionMs);
      } else if (this.state === 'idle') {
        await this.advance();
      }
      this.emit('changed');
    });
  }

  get isHostPaused(): boolean {
    return this.hostPaused;
  }

  estimatedPosition(now = Date.now()): number {
    if (this.state !== 'playing') return this.positionMs;
    const pos = this.positionMs + (now - this.sampledAt);
    return this.durationMs !== null ? Math.min(pos, this.durationMs) : pos;
  }

  // ---------- internals ----------

  private enqueue(fn: () => Promise<void>): Promise<void> {
    const next = this.chain.then(fn).catch((err: Error) => this.log.error({ err: err.message, stack: err.stack }, 'playback transition failed'));
    this.chain = next;
    return next;
  }

  private isCurrent(adapter: PlayerAdapter, itemId: number): boolean {
    return this.adapter === adapter && this.current?.id === itemId;
  }

  private async advanceIfIdle(): Promise<void> {
    if (this.state === 'idle' && !this.hostPaused) await this.advance();
  }

  private async finishAndAdvance(status: 'played' | 'skipped' | 'failed' | 'removed', error?: string): Promise<void> {
    const item = this.current;
    if (item) {
      this.store.updateItem(item.id, { status, endedAt: Date.now(), error: error ?? null });
      this.log.info({ itemId: item.id, title: item.title, status }, 'finished');
    }
    if (status !== 'played' && this.adapter) await this.adapter.stop().catch(() => {});
    this.current = null;
    this.adapter = null;
    this.state = 'idle';
    if (this.hostPaused) {
      this.emit('changed');
      return;
    }
    await this.advance();
  }

  private async advance(): Promise<void> {
    for (let attempt = 0; attempt < MAX_START_ATTEMPTS; attempt++) {
      const candidates = this.store.listItems(['queued']);
      if (candidates.length === 0) {
        await this.goIdle();
        return;
      }
      const votes = this.store.voters('votes', candidates.map((c) => c.id));
      const next = selectNext(
        candidates.map((c) => ({ ...c, votes: votes.get(c.id)?.size ?? 0 })),
        this.store.lastPlayedAtByUser(),
      )!;
      const adapter = this.adapters.get(next.playKind);
      if (!adapter) {
        this.queue.handlePlayFailure(next, new Error(`No player for ${next.playKind}`));
        continue;
      }
      if (this.lastAdapter && this.lastAdapter !== adapter) await this.lastAdapter.stop().catch(() => {});

      const item = this.store.updateItem(next.id, { status: 'playing', startedAt: Date.now() });
      this.current = item;
      this.adapter = adapter;
      this.lastAdapter = adapter;
      this.state = 'starting';
      this.alert = null;
      this.durationMs = item.durationMs;
      this.sample(0);
      this.emit('changed');

      try {
        this.log.info({ itemId: item.id, title: item.title, via: item.playKind }, 'starting');
        await adapter.play(item);
        if (this.current?.id !== item.id) return; // replaced meanwhile
        this.state = 'playing';
        this.lastProgressAt = Date.now();
        this.sample(0);
        this.emit('changed');
        return;
      } catch (err) {
        this.log.warn({ itemId: item.id, err: (err as Error).message }, 'could not start playback');
        this.current = null;
        this.adapter = null;
        this.state = 'idle';
        this.queue.handlePlayFailure(item, err as Error);
      }
    }
    await this.goIdle();
  }

  private async goIdle(): Promise<void> {
    if (this.lastAdapter) await this.lastAdapter.stop().catch(() => {});
    this.lastAdapter = null;
    this.current = null;
    this.adapter = null;
    this.state = 'idle';
    this.sample(0);
    this.emit('changed');
  }

  private onProgress(adapter: PlayerAdapter, e: ProgressEvent): void {
    if (!this.isCurrent(adapter, e.itemId) || this.state === 'starting') return;
    let changed = false;
    if (e.positionMs !== this.positionMs) this.lastProgressAt = Date.now();
    if (e.durationMs !== null && e.durationMs !== this.durationMs) {
      this.durationMs = e.durationMs;
      if (this.current && !this.current.durationMs) {
        this.current = this.store.updateItem(this.current.id, { durationMs: e.durationMs });
      }
      changed = true;
    }
    // Re-sync if our interpolated clock drifted noticeably.
    if (Math.abs(this.estimatedPosition() - e.positionMs) > 1500) changed = true;
    if (e.playing && this.state === 'paused') {
      this.state = 'playing';
      this.hostPaused = false;
      this.alert = null;
      changed = true;
    } else if (!e.playing && this.state === 'playing') {
      this.state = 'paused';
      this.alert = `Paused outside Badger Audio (in the ${PLAYER_NAMES[adapter.kind]}).`;
      changed = true;
    }
    this.sample(e.positionMs);
    if (changed) this.emit('changed');
  }

  private checkStall(): void {
    if (this.state !== 'playing' || !this.current) return;
    if (Date.now() - this.lastProgressAt > STALL_TIMEOUT_MS) {
      this.log.warn({ itemId: this.current.id }, 'playback stalled');
      this.enqueue(() => this.finishAndAdvance('failed', 'Playback stalled.'));
    }
  }

  private sample(positionMs: number): void {
    this.positionMs = positionMs;
    this.sampledAt = Date.now();
  }
}
