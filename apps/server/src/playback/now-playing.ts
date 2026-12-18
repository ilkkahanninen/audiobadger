import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { PlayerKind } from './adapters/types.ts';

/** What plays, written down so that AudioBadger can carry on with it after a restart. */
export interface NowPlaying {
  /** The song playing or starting, if any. */
  itemId: number | null;
  /** Its player. */
  player: PlayerKind | null;
  /** It's a song from earlier, playing because the queue ran out. */
  filler: boolean;
  /** The host pressed Pause. */
  hostPaused: boolean;
  /** A song has played, so an empty queue is filled with songs from earlier. */
  mayFill: boolean;
  /** When this was written down (ms since the epoch). */
  at: number;
}

export interface NowPlayingMemory {
  read(): NowPlaying | null;
  write(nowPlaying: NowPlaying): void;
}

const PLAYERS: readonly PlayerKind[] = ['file', 'tidal', 'spotify', 'roon'];

/** Keeps it in a JSON file, replaced whole each time, so a crash never leaves half of one. */
export class NowPlayingFile implements NowPlayingMemory {
  constructor(private readonly path: string) {}

  read(): NowPlaying | null {
    try {
      return parseNowPlaying(JSON.parse(readFileSync(this.path, 'utf8')));
    } catch {
      return null;
    }
  }

  write(nowPlaying: NowPlaying): void {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(nowPlaying));
    renameSync(tmp, this.path);
  }
}

/** The record, or null if it isn't one (a file from another version, say). */
export function parseNowPlaying(v: unknown): NowPlaying | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  const itemId = r.itemId === null || Number.isInteger(r.itemId) ? (r.itemId as number | null) : undefined;
  const player = r.player === null || PLAYERS.includes(r.player as PlayerKind) ? (r.player as PlayerKind | null) : undefined;
  if (itemId === undefined || player === undefined || typeof r.at !== 'number') return null;
  if (typeof r.filler !== 'boolean' || typeof r.hostPaused !== 'boolean' || typeof r.mayFill !== 'boolean') return null;
  return { itemId, player, filler: r.filler, hostPaused: r.hostPaused, mayFill: r.mayFill, at: r.at };
}
