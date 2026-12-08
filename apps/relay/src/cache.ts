import type { Headers } from './protocol.ts';

export interface CachedResponse {
  status: number;
  headers: Headers;
  body: Buffer;
}

/** Largest response kept: the app's files and artwork are far smaller. */
export const MAX_ENTRY_BYTES = 1024 * 1024;

/**
 * The app's files and artwork AudioBadger said can be kept, so each guest's phone doesn't fetch
 * them over the laptop's uplink. Kept in memory, least recently used dropped first, and emptied
 * when AudioBadger disconnects (it may come back with another version of the app).
 */
export class ResponseCache {
  private readonly entries = new Map<string, CachedResponse>();
  private bytes = 0;
  private readonly maxBytes: number;

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }

  /** Responses that set cookies or vary by request headers are never kept. */
  static canKeep(headers: Headers): boolean {
    return headers['set-cookie'] === undefined && headers['vary'] === undefined;
  }

  get(key: string): CachedResponse | undefined {
    const entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    return entry;
  }

  set(key: string, entry: CachedResponse): void {
    if (entry.body.byteLength > Math.min(MAX_ENTRY_BYTES, this.maxBytes) || !ResponseCache.canKeep(entry.headers)) return;
    this.delete(key);
    this.entries.set(key, entry);
    this.bytes += entry.body.byteLength;
    for (const [oldest] of this.entries) {
      if (this.bytes <= this.maxBytes) break;
      this.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
    this.bytes = 0;
  }

  get size(): number {
    return this.entries.size;
  }

  private delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.bytes -= entry.body.byteLength;
    this.entries.delete(key);
  }
}
