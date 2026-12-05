import type { EventEmitter } from 'node:events';
import type { PlayKind, SourceHealth } from '@badger/shared';
import type { QueueItem } from '../../db/store.ts';

export interface ProgressEvent {
  itemId: number;
  positionMs: number;
  durationMs: number | null;
  playing: boolean;
}

export interface AdapterEvents {
  progress: [ProgressEvent];
  ended: [{ itemId: number }];
  error: [{ itemId: number; error: Error }];
  /** Something the host should know about the item, e.g. an ad playing first. `null` clears it. */
  notice: [{ itemId: number; message: string | null }];
}

/**
 * A playback backend. Only one item plays at a time per adapter; `play` replaces
 * whatever was playing. The controller ignores events for items it isn't playing.
 */
export interface PlayerAdapter extends EventEmitter<AdapterEvents> {
  readonly kind: PlayKind;
  health(): Promise<SourceHealth>;
  /** Resolves once playback has actually started; rejects if it can't start. */
  play(item: QueueItem): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  /** Stops/pauses playback so this adapter is silent. Safe to call when idle. */
  stop(): Promise<void>;
  dispose(): Promise<void>;
}

export class AdapterUnavailableError extends Error {}
