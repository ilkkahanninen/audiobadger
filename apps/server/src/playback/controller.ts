import { EventEmitter } from 'node:events';
import type { QueueItem, Store } from '../db/store.ts';
import type { QueueService } from '../queue/queue-service.ts';
import { selectNext } from '../queue/selector.ts';
import type { PlayerAdapter, PlayerKind, Players, ProgressEvent } from './adapters/types.ts';
import type { FillerPicker } from './filler.ts';

export type PlaybackState = 'idle' | 'starting' | 'playing' | 'paused';

interface Logger {
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

const PLAYER_NAMES: Record<PlayerKind, string> = { file: 'the player', tidal: 'the TIDAL app', spotify: 'the Spotify app', roon: 'Roon' };
const STALL_TIMEOUT_MS = 20_000;
const MAX_START_ATTEMPTS = 10;

/**
 * Owns "what is playing now". Picks the next song with the selector when the current one
 * ends, is skipped or fails, and drives the matching adapter. All transitions run one at
 * a time through a promise chain so overlapping events can't double-advance the queue.
 *
 * When the queue runs out and the setting is on, it plays songs from earlier ("fillers"). A
 * filler plays its original row again without changing it, so history and fairness are
 * untouched, and it gives way as soon as a guest's song is ready. Starting the app with an
 * empty queue isn't the queue running out: it stays quiet until a song has played, or the host
 * presses Play.
 */
export class PlaybackController extends EventEmitter<{ changed: [] }> {
  state: PlaybackState = 'idle';
  alert: string | null = null;
  /** While a song starts: what's going on, if the player says (e.g. it's being copied to Roon). */
  status: string | null = null;
  current: QueueItem | null = null;
  /** The current song is from earlier, playing because the queue is empty. */
  filler = false;
  positionMs = 0;
  durationMs: number | null = null;
  sampledAt = Date.now();

  private adapter: PlayerAdapter | null = null;
  private lastAdapter: PlayerAdapter | null = null;
  private hostPaused = false;
  private lastProgressAt = 0;
  private chain: Promise<void> = Promise.resolve();
  private watchdog: NodeJS.Timeout | null = null;
  private initialized = false;
  /** A silence may be filled with songs from earlier: a guest's song has played, or the host pressed Play. */
  private mayFill = false;

  constructor(
    private readonly store: Store,
    private readonly players: Players,
    private readonly queue: QueueService,
    private readonly log: Logger,
    private readonly fillers: FillerPicker | null = null,
  ) {
    super();
  }

  init(): void {
    this.initialized = true;
    // Anything left "playing" by a previous run counts as played.
    for (const item of this.store.listItems(['playing'])) {
      this.store.updateItem(item.id, { status: 'played', endedAt: Date.now() });
    }
    for (const adapter of this.players.all) {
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
      adapter.on('status', ({ itemId, message }) => {
        if (!this.isCurrent(adapter, itemId) || this.state !== 'starting' || message === this.status) return;
        this.status = message;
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
    for (const adapter of this.players.all) await adapter.dispose().catch(() => {});
  }

  /** Start playing if idle and something is queued; a song from earlier gives way to a queued one. */
  kick(): void {
    if (!this.initialized || this.hostPaused) return;
    if (this.state === 'idle') this.enqueue(() => this.advanceIfIdle());
    else if (this.filler) this.enqueue(() => this.interruptFiller());
  }

  /** Settings changed: songs from earlier may start, or stop if that was turned off. */
  settingsChanged(): void {
    if (this.filler && !this.fillingEnabled()) {
      this.enqueue(async () => {
        if (this.filler && !this.fillingEnabled()) await this.goIdle();
      });
    } else {
      this.kick();
    }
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
      if (this.filler && this.hasQueued()) {
        // A song was added while paused: play it rather than the song from earlier.
        await this.finishAndAdvance('skipped');
      } else if (this.adapter && this.current && this.state === 'paused') {
        await this.adapter.resume();
        this.state = 'playing';
        this.lastProgressAt = Date.now();
        this.sample(this.positionMs);
      } else if (this.state === 'idle') {
        this.mayFill = true;
        await this.advance();
      }
      this.emit('changed');
    });
  }

  /**
   * Runs `erase`, which forgets the songs that are done (or only `song`, a sourceRef), between
   * songs. A song from earlier that's playing stops if it's one of them; another may follow.
   */
  forgetHistory<T>(erase: () => Promise<T>, song?: string): Promise<T> {
    return this.run(async () => {
      if (this.filler && (song === undefined || this.current?.sourceRef === song)) {
        this.log.info({ itemId: this.current?.id }, 'the song from earlier was erased from the history, so it stops');
        await this.goIdle();
      }
      if (song === undefined) this.fillers?.reset();
      return erase();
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

  /** Like enqueue, but gives back fn's result or error. */
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.chain.then(fn);
    this.chain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private isCurrent(adapter: PlayerAdapter, itemId: number): boolean {
    return this.adapter === adapter && this.current?.id === itemId;
  }

  private async advanceIfIdle(): Promise<void> {
    if (this.state === 'idle' && !this.hostPaused) await this.advance();
  }

  private async finishAndAdvance(status: 'played' | 'skipped' | 'failed' | 'removed', error?: string): Promise<void> {
    const item = this.current;
    if (item && this.filler) {
      // The row keeps its original play.
      if (status === 'failed') this.fillers?.failed(item);
      this.log.info({ itemId: item.id, title: item.title, status }, 'song from earlier finished');
    } else if (item) {
      this.store.updateItem(item.id, { status, endedAt: Date.now(), error: error ?? null });
      this.log.info({ itemId: item.id, title: item.title, status }, 'finished');
    }
    if (status !== 'played' && this.adapter) await this.adapter.stop().catch(() => {});
    this.current = null;
    this.adapter = null;
    this.filler = false;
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
        await this.playFiller();
        return;
      }
      const votes = this.store.voters('votes', candidates.map((c) => c.id));
      const next = selectNext(
        candidates.map((c) => ({ ...c, votes: votes.get(c.id)?.size ?? 0 })),
        this.store.lastPlayedAtByUser(),
      )!;
      const adapter = this.players.for(next);
      if (!adapter) {
        this.queue.handlePlayFailure(next, new Error(`No player for ${next.playKind}`));
        continue;
      }
      const item = this.store.updateItem(next.id, { status: 'playing', startedAt: Date.now() });
      const result = await this.startOrFallBack(item, adapter, false);
      if (result === true) {
        this.mayFill = true;
        return;
      }
      this.queue.handlePlayFailure(item, result);
    }
    await this.goIdle();
  }

  /** The queue is empty: play a song from earlier if that's on and the queue ran out, otherwise go quiet. */
  private async playFiller(): Promise<void> {
    if (this.fillers && this.mayFill && this.fillingEnabled()) {
      for (let attempt = 0; attempt < MAX_START_ATTEMPTS; attempt++) {
        const item = this.fillers.pick();
        if (!item) break;
        const adapter = this.players.for(item);
        if (!adapter) {
          this.fillers.failed(item);
          continue;
        }
        this.fillers.started(item);
        // Skip votes from its first play don't count now.
        this.store.clearVotes('skip_votes', item.id);
        const result = await this.startOrFallBack(item, adapter, true);
        if (result === true) return;
        this.fillers.failed(item);
      }
    }
    await this.goIdle();
  }

  /**
   * Starts an item. If that fails and the song now has another player (e.g. Roon went away, or
   * a file couldn't be added to Roon's library), tries that one.
   */
  private async startOrFallBack(item: QueueItem, adapter: PlayerAdapter, filler: boolean): Promise<true | Error> {
    const result = await this.start(item, adapter, filler);
    if (result === true) return true;
    const other = this.players.for(item);
    if (!other || other === adapter) return result;
    this.log.info({ itemId: item.id, via: other.kind }, 'trying another player');
    return this.start(item, other, filler);
  }

  /** Starts an item: true once it plays, or why it couldn't start. */
  private async start(item: QueueItem, adapter: PlayerAdapter, filler: boolean): Promise<true | Error> {
    if (this.lastAdapter && this.lastAdapter !== adapter) await this.lastAdapter.stop().catch(() => {});
    this.current = item;
    this.adapter = adapter;
    this.lastAdapter = adapter;
    this.filler = filler;
    this.state = 'starting';
    this.alert = null;
    this.status = null;
    this.durationMs = item.durationMs;
    this.sample(0);
    this.emit('changed');

    try {
      this.log.info({ itemId: item.id, title: item.title, via: adapter.kind, filler }, 'starting');
      await adapter.play(item);
      if (this.current?.id === item.id) {
        this.state = 'playing';
        this.status = null;
        this.lastProgressAt = Date.now();
        this.sample(0);
        this.emit('changed');
      }
      return true;
    } catch (err) {
      this.log.warn({ itemId: item.id, err: (err as Error).message }, 'could not start playback');
      this.current = null;
      this.adapter = null;
      this.filler = false;
      this.state = 'idle';
      this.status = null;
      return err as Error;
    }
  }

  private async interruptFiller(): Promise<void> {
    if (!this.filler || this.hostPaused || !this.hasQueued()) return;
    this.log.info({ itemId: this.current?.id }, 'a song is ready, so the song from earlier stops');
    await this.finishAndAdvance('skipped');
  }

  private hasQueued(): boolean {
    return this.store.listItems(['queued']).length > 0;
  }

  private fillingEnabled(): boolean {
    return this.store.getSettings().fillWithPastSongs;
  }

  private async goIdle(): Promise<void> {
    if (this.lastAdapter) await this.lastAdapter.stop().catch(() => {});
    this.lastAdapter = null;
    this.current = null;
    this.adapter = null;
    this.filler = false;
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
      this.alert = `Paused outside AudioBadger (in ${PLAYER_NAMES[adapter.kind]}).`;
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
