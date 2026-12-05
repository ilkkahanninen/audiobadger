import { existsSync } from 'node:fs';
import type { PlayKind } from '@badger/shared';
import type { QueueItem, Store } from '../db/store.ts';

export interface FillerOptions {
  /** Whether songs of this kind can play right now (e.g. the Spotify app is available). */
  canPlay: (kind: PlayKind) => boolean;
  fileExists?: (path: string) => boolean;
  random?: () => number;
}

/**
 * Picks songs from earlier in the party to play while the queue is empty: songs that played to
 * the end (not skipped), by guests who aren't banned, that can still play. Each song once, and
 * never one of the most recently heard, so the song that just ended doesn't come straight back.
 */
export class FillerPicker {
  /** sourceRef → when it last started as a filler. */
  private readonly heardAt = new Map<string, number>();
  /** Items that failed to play as fillers; not tried again. */
  private readonly broken = new Set<number>();

  constructor(
    private readonly store: Store,
    private readonly opts: FillerOptions,
  ) {}

  pick(): QueueItem | null {
    const banned = new Set(
      this.store
        .listUsers()
        .filter((u) => u.bannedAt)
        .map((u) => u.id),
    );
    const seen = new Set<string>();
    const candidates: { item: QueueItem; heardAt: number }[] = [];
    for (const item of this.store.listItems(['played'])) {
      if (seen.has(item.sourceRef) || banned.has(item.userId) || this.broken.has(item.id) || !this.playable(item)) continue;
      seen.add(item.sourceRef);
      candidates.push({ item, heardAt: Math.max(item.endedAt ?? 0, this.heardAt.get(item.sourceRef) ?? 0) });
    }
    return chooseFiller(candidates, this.opts.random)?.item ?? null;
  }

  started(item: QueueItem, now = Date.now()): void {
    this.heardAt.set(item.sourceRef, now);
  }

  failed(item: QueueItem): void {
    this.broken.add(item.id);
  }

  /** The history was erased. */
  reset(): void {
    this.heardAt.clear();
    this.broken.clear();
  }

  private playable(item: QueueItem): boolean {
    if (!this.opts.canPlay(item.playKind)) return false;
    if (item.playKind !== 'file') return item.playRef !== null;
    return item.filePath !== null && (this.opts.fileExists ?? existsSync)(item.filePath);
  }
}

/** A random pick from the half of the candidates heard longest ago. */
export function chooseFiller<T extends { heardAt: number }>(candidates: readonly T[], random = Math.random): T | undefined {
  if (candidates.length === 0) return undefined;
  const oldest = [...candidates].sort((a, b) => a.heardAt - b.heardAt).slice(0, Math.ceil(candidates.length / 2));
  return oldest[Math.min(oldest.length - 1, Math.floor(random() * oldest.length))];
}
