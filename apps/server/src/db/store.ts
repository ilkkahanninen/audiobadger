import {
  DEFAULT_SETTINGS,
  settingsSchema,
  type ItemStatus,
  type PlayKind,
  type Settings,
  type SourceKind,
  type UserRole,
} from '@badger/shared';
import type { Sites } from '../media/ytdlp.ts';
import type { DB } from './db.ts';

export interface User {
  id: number;
  nickname: string;
  tokenHash: string;
  role: UserRole;
  createdAt: number;
  lastSeenAt: number;
  bannedAt: number | null;
}

export interface QueueItem {
  id: number;
  userId: number;
  sourceKind: SourceKind;
  /** Canonical reference used for duplicate detection. */
  sourceRef: string;
  url: string | null;
  playKind: PlayKind;
  /** Provider reference for spotify/tidal playback (track id). */
  playRef: string | null;
  filePath: string | null;
  title: string;
  artist: string | null;
  artworkUrl: string | null;
  durationMs: number | null;
  status: ItemStatus;
  fallback: 'youtube' | null;
  error: string | null;
  addedAt: number;
  startedAt: number | null;
  endedAt: number | null;
  /** Which pages yt-dlp may open to download it: only known sites, when a guest over the Internet added it. */
  sites: Sites;
  /** How much to turn its file up or down (dB) to play at the party's loudness; null until it's measured. */
  gainDb: number | null;
}

export type NewQueueItem = Omit<QueueItem, 'id' | 'startedAt' | 'endedAt' | 'error' | 'fallback' | 'sites' | 'gainDb'> &
  Partial<Pick<QueueItem, 'error' | 'fallback' | 'sites' | 'gainDb'>>;

const ITEM_COLUMNS: Record<keyof QueueItem, string> = {
  id: 'id',
  userId: 'user_id',
  sourceKind: 'source_kind',
  sourceRef: 'source_ref',
  url: 'url',
  playKind: 'play_kind',
  playRef: 'play_ref',
  filePath: 'file_path',
  title: 'title',
  artist: 'artist',
  artworkUrl: 'artwork_url',
  durationMs: 'duration_ms',
  status: 'status',
  fallback: 'fallback',
  error: 'error',
  addedAt: 'added_at',
  startedAt: 'started_at',
  endedAt: 'ended_at',
  sites: 'sites',
  gainDb: 'gain_db',
};

const ITEM_SELECT = `SELECT ${Object.entries(ITEM_COLUMNS)
  .map(([k, c]) => `${c} AS ${k}`)
  .join(', ')} FROM queue_items`;

const USER_SELECT = `SELECT id, nickname, token_hash AS tokenHash, role, created_at AS createdAt,
  last_seen_at AS lastSeenAt, banned_at AS bannedAt FROM users`;

export const ACTIVE_STATUSES: ItemStatus[] = ['pending', 'queued'];

export class NicknameTakenError extends Error {
  constructor() {
    super('That nickname is already taken.');
  }
}

/** Songs that are done: the party's history. */
export const FINISHED: readonly ItemStatus[] = ['played', 'skipped', 'failed', 'removed'];
const FINISHED_SQL = FINISHED.map((s) => `'${s}'`).join(', ');

export class Store {
  constructor(private readonly db: DB) {}

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  // ---------- users ----------

  createUser(nickname: string, tokenHash: string, now = Date.now()): User {
    try {
      const info = this.db
        .prepare('INSERT INTO users (nickname, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?)')
        .run(nickname, tokenHash, now, now);
      return this.getUser(Number(info.lastInsertRowid))!;
    } catch (err) {
      if (String(err).includes('UNIQUE') && String(err).includes('nickname')) throw new NicknameTakenError();
      throw err;
    }
  }

  getUser(id: number): User | undefined {
    return this.db.prepare(`${USER_SELECT} WHERE id = ?`).get(id) as User | undefined;
  }

  getUserByTokenHash(hash: string): User | undefined {
    return this.db.prepare(`${USER_SELECT} WHERE token_hash = ?`).get(hash) as User | undefined;
  }

  listUsers(): User[] {
    return this.db.prepare(`${USER_SELECT} ORDER BY last_seen_at DESC`).all() as User[];
  }

  touchUser(id: number, now = Date.now()): void {
    this.db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(now, id);
  }

  renameUser(id: number, nickname: string): void {
    try {
      this.db.prepare('UPDATE users SET nickname = ? WHERE id = ?').run(nickname, id);
    } catch (err) {
      if (String(err).includes('UNIQUE')) throw new NicknameTakenError();
      throw err;
    }
  }

  setRole(id: number, role: UserRole): void {
    this.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
  }

  setBanned(id: number, banned: boolean, now = Date.now()): void {
    this.db.prepare('UPDATE users SET banned_at = ? WHERE id = ?').run(banned ? now : null, id);
  }

  // ---------- queue ----------

  insertItem(item: NewQueueItem): QueueItem {
    const cols = Object.keys(item) as (keyof NewQueueItem)[];
    const info = this.db
      .prepare(
        `INSERT INTO queue_items (${cols.map((c) => ITEM_COLUMNS[c]).join(', ')})
         VALUES (${cols.map(() => '?').join(', ')})`,
      )
      .run(...cols.map((c) => item[c] ?? null));
    return this.getItem(Number(info.lastInsertRowid))!;
  }

  getItem(id: number): QueueItem | undefined {
    return this.db.prepare(`${ITEM_SELECT} WHERE id = ?`).get(id) as QueueItem | undefined;
  }

  updateItem(id: number, patch: Partial<Omit<QueueItem, 'id'>>): QueueItem {
    const cols = Object.keys(patch) as (keyof typeof patch)[];
    if (cols.length > 0) {
      this.db
        .prepare(`UPDATE queue_items SET ${cols.map((c) => `${ITEM_COLUMNS[c]} = ?`).join(', ')} WHERE id = ?`)
        .run(...cols.map((c) => patch[c] ?? null), id);
    }
    return this.getItem(id)!;
  }

  listItems(statuses: ItemStatus[]): QueueItem[] {
    return this.db
      .prepare(`${ITEM_SELECT} WHERE status IN (${statuses.map(() => '?').join(', ')}) ORDER BY added_at, id`)
      .all(...statuses) as QueueItem[];
  }

  getPlaying(): QueueItem | undefined {
    return this.db.prepare(`${ITEM_SELECT} WHERE status = 'playing' ORDER BY started_at DESC LIMIT 1`).get() as
      | QueueItem
      | undefined;
  }

  countActiveForUser(userId: number): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM queue_items WHERE user_id = ? AND status IN ('pending', 'queued')`)
      .get(userId) as { n: number };
    return row.n;
  }

  findActiveBySourceRef(sourceRef: string): QueueItem | undefined {
    return this.db
      .prepare(`${ITEM_SELECT} WHERE source_ref = ? AND status IN ('pending', 'queued', 'playing') LIMIT 1`)
      .get(sourceRef) as QueueItem | undefined;
  }

  /** Most recent start time of any song each user has had played (played, skipped or playing). */
  lastPlayedAtByUser(): Map<number, number> {
    const rows = this.db
      .prepare(
        `SELECT user_id AS userId, MAX(started_at) AS t FROM queue_items
         WHERE started_at IS NOT NULL GROUP BY user_id`,
      )
      .all() as { userId: number; t: number }[];
    return new Map(rows.map((r) => [r.userId, r.t]));
  }

  /** Songs that played or were skipped since `since`, newest first ("Played earlier"). */
  recentItems(since: number, limit = 500): QueueItem[] {
    return this.db
      .prepare(`${ITEM_SELECT} WHERE status IN ('played', 'skipped') AND ended_at >= ? ORDER BY ended_at DESC LIMIT ?`)
      .all(since, limit) as QueueItem[];
  }

  /** A guest's songs that failed since `since`, however long they waited before that. */
  failedItemsForUser(userId: number, since: number): QueueItem[] {
    return this.db
      .prepare(
        `${ITEM_SELECT} WHERE user_id = ? AND status = 'failed' AND COALESCE(ended_at, added_at) >= ?
         ORDER BY COALESCE(ended_at, added_at) DESC`,
      )
      .all(userId, since) as QueueItem[];
  }

  countFinishedItems(): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM queue_items WHERE status IN (${FINISHED_SQL})`).get() as { n: number }).n;
  }

  /** Deletes the songs that are done (only plays of `sourceRef` if given), with their votes, and returns them. */
  deleteFinishedItems(sourceRef?: string): QueueItem[] {
    const where = `status IN (${FINISHED_SQL})${sourceRef === undefined ? '' : ' AND source_ref = ?'}`;
    const args = sourceRef === undefined ? [] : [sourceRef];
    return this.transaction(() => {
      const items = this.db.prepare(`${ITEM_SELECT} WHERE ${where}`).all(...args) as QueueItem[];
      this.db.prepare(`DELETE FROM queue_items WHERE ${where}`).run(...args);
      return items;
    });
  }

  /** Items whose files can be deleted: finished and older than the cutoff. */
  finishedItemsWithFiles(endedBefore: number): QueueItem[] {
    return this.db
      .prepare(
        `${ITEM_SELECT} WHERE file_path IS NOT NULL AND status IN (${FINISHED_SQL})
         AND COALESCE(ended_at, added_at) < ?`,
      )
      .all(endedBefore) as QueueItem[];
  }

  // ---------- votes ----------

  setVote(table: 'votes' | 'skip_votes', itemId: number, userId: number, on: boolean, now = Date.now()): void {
    if (on) {
      this.db
        .prepare(`INSERT OR IGNORE INTO ${table} (queue_item_id, user_id, created_at) VALUES (?, ?, ?)`)
        .run(itemId, userId, now);
    } else {
      this.db.prepare(`DELETE FROM ${table} WHERE queue_item_id = ? AND user_id = ?`).run(itemId, userId);
    }
  }

  /** The data directory moved: points stored file paths at the new place. */
  moveFilePaths(from: string, to: string): void {
    this.db
      .prepare('UPDATE queue_items SET file_path = ? || substr(file_path, ?) WHERE substr(file_path, 1, ?) = ?')
      .run(to, from.length + 1, from.length + 1, `${from}/`);
  }

  clearVotes(table: 'votes' | 'skip_votes', itemId: number): void {
    this.db.prepare(`DELETE FROM ${table} WHERE queue_item_id = ?`).run(itemId);
  }

  /** Map of itemId → voter user ids, for the given items. */
  voters(table: 'votes' | 'skip_votes', itemIds: number[]): Map<number, Set<number>> {
    const result = new Map<number, Set<number>>(itemIds.map((id) => [id, new Set()]));
    if (itemIds.length === 0) return result;
    const rows = this.db
      .prepare(
        `SELECT queue_item_id AS itemId, user_id AS userId FROM ${table}
         WHERE queue_item_id IN (${itemIds.map(() => '?').join(', ')})`,
      )
      .all(...itemIds) as { itemId: number; userId: number }[];
    for (const r of rows) result.get(r.itemId)?.add(r.userId);
    return result;
  }

  // ---------- settings ----------

  getSettings(): Settings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
    const stored = Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value)]));
    const merged = { ...DEFAULT_SETTINGS, ...stored };
    const parsed = settingsSchema.safeParse(merged);
    return parsed.success ? parsed.data : DEFAULT_SETTINGS;
  }

  updateSettings(patch: Partial<Settings>): Settings {
    const next = settingsSchema.parse({ ...this.getSettings(), ...patch });
    const stmt = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
    this.transaction(() => {
      for (const [k, v] of Object.entries(patch)) stmt.run(k, JSON.stringify(v));
    });
    return next;
  }
}
