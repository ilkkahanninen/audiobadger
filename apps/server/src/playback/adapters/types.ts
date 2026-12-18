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
  /** While the item starts: what's going on, when it takes a while (e.g. copying it to Roon). `null` clears it. */
  status: [{ itemId: number; message: string | null }];
}

/** A song's own player (its `PlayKind`), or Roon, which can play every kind. */
export type PlayerKind = PlayKind | 'roon';

/**
 * A playback backend. Only one item plays at a time per adapter; `play` replaces
 * whatever was playing. The controller ignores events for items it isn't playing.
 */
export interface PlayerAdapter extends EventEmitter<AdapterEvents> {
  readonly kind: PlayerKind;
  health(): Promise<SourceHealth>;
  /** Resolves once playback has actually started; rejects if it can't start. */
  play(item: QueueItem): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  /** Stops/pauses playback so this adapter is silent. Safe to call when idle. */
  stop(): Promise<void>;
  /**
   * After a restart: watches `item` again if this player is still playing it, or has it paused, and
   * says where it is. Null if the player has moved on or doesn't have it; nothing changes then.
   */
  adopt?(item: QueueItem): Promise<ProgressEvent | null>;
  /** Lets go of the player. What plays goes on, so AudioBadger can carry on with it after a restart (adopt). */
  dispose(): Promise<void>;
}

export class AdapterUnavailableError extends Error {}

/** The players, and which one plays a song right now (e.g. Roon while it's on). */
export interface Players {
  readonly all: readonly PlayerAdapter[];
  for(item: QueueItem): PlayerAdapter | undefined;
}

/** Each song plays with the player of its own kind. */
export function playersByKind(adapters: ReadonlyMap<PlayKind, PlayerAdapter>): Players {
  return { all: [...new Set(adapters.values())], for: (item) => adapters.get(item.playKind) };
}
