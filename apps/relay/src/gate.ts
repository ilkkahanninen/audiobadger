import { ipKey } from './client-ip.ts';
import { joinKey, safeEqual, sessionToken } from './keys.ts';
import { normalizePassword } from './protocol.ts';

/** Wrong tries from one address before it has to wait. */
const FREE_TRIES = 5;
/** The first wait; each further wrong try doubles it, up to MAX_LOCK_MS. */
const FIRST_LOCK_MS = 60_000;
const MAX_LOCK_MS = 60 * 60_000;
/** An address's wrong tries are forgotten after a day without any. */
const FORGET_AFTER_MS = 24 * 60 * 60_000;
/**
 * Wrong passwords from everyone together: this many within the window pauses password logins.
 * Per-address limits can't stop guessing from many addresses; this does: at most about 120
 * guesses an hour, about a 0.2% chance of finding 4 letters during an 8-hour party. The QR code's
 * key and existing sessions keep working meanwhile, and the host can lift the pause.
 */
const GLOBAL_MAX_FAILURES = 20;
const GLOBAL_WINDOW_MS = 10 * 60_000;
const GLOBAL_PAUSE_MS = 10 * 60_000;
/** Addresses tracked at most; the least recent are forgotten first. */
const MAX_TRACKED = 10_000;

export interface LoginAttempt {
  password?: unknown;
  key?: unknown;
}

export type LoginResult = { ok: true } | { ok: false; status: 400 | 401 | 429 | 503; error: string; retryAfterMs?: number };

export interface GateOptions {
  relayKey: string;
  now?: () => number;
  /** Wrong tries or the pause changed: AudioBadger shows them to the host. */
  onChange?: () => void;
}

export const OFFLINE_MESSAGE = 'The party isn’t on right now. Try again later.';

/**
 * Who gets in: the party password (with limits on guessing), the QR code's key, and the session
 * cookie either of them gives.
 */
export class Gate {
  /** Wrong passwords since AudioBadger connected. */
  failedLogins = 0;

  private password: string | null = null;
  private readonly tries = new Map<string, { failures: number; lockedUntil: number; lastAt: number }>();
  private recentFailures: number[] = [];
  private pausedUntil = 0;
  private readonly relayKey: string;
  private readonly now: () => number;
  private readonly onChange: () => void;

  constructor(options: GateOptions) {
    this.relayKey = options.relayKey;
    this.now = options.now ?? Date.now;
    this.onChange = options.onChange ?? (() => {});
  }

  /** The party's password, or null while AudioBadger isn't connected (nobody gets in then). */
  setPassword(password: string | null): void {
    const next = password === null ? null : normalizePassword(password);
    if (next === this.password) return;
    if (this.password === null || next === null) this.failedLogins = 0;
    this.password = next;
  }

  /** The session cookie's value for the current password. */
  session(): string | null {
    return this.password === null ? null : sessionToken(this.relayKey, this.password);
  }

  isSession(value: string | undefined): boolean {
    const session = this.session();
    return session !== null && value !== undefined && safeEqual(value, session);
  }

  /** Password logins are paused until then, after too many wrong passwords. */
  lockedUntil(): number | null {
    return this.pausedUntil > this.now() ? this.pausedUntil : null;
  }

  /** The host lifts the pause. */
  unlock(): void {
    this.pausedUntil = 0;
    this.recentFailures = [];
    this.onChange();
  }

  login(ip: string, attempt: LoginAttempt): LoginResult {
    const now = this.now();
    if (this.password === null) return { ok: false, status: 503, error: OFFLINE_MESSAGE };
    this.forgetOld(now);
    const who = ipKey(ip);
    const lockedUntil = this.tries.get(who)?.lockedUntil ?? 0;
    if (lockedUntil > now) return tooMany(lockedUntil - now);

    if (typeof attempt.key === 'string') {
      if (safeEqual(attempt.key, joinKey(this.relayKey, this.password))) return this.succeeded(who);
      // A wrong key isn't a password guess, but repeated ones still have to wait.
      return this.failed(who, now, false) ?? { ok: false, status: 401, error: 'That link no longer works. Type the password instead.' };
    }
    if (typeof attempt.password !== 'string' || !attempt.password.trim()) {
      return { ok: false, status: 400, error: 'Type the party’s password.' };
    }
    if (this.pausedUntil > now) {
      const wait = this.pausedUntil - now;
      return {
        ok: false,
        status: 429,
        error: `Too many wrong passwords have been tried. Try again in ${minutes(wait)}, or scan the QR code at the party.`,
        retryAfterMs: wait,
      };
    }
    if (safeEqual(normalizePassword(attempt.password), this.password)) return this.succeeded(who);
    return this.failed(who, now, true) ?? { ok: false, status: 401, error: 'That’s not the password.' };
  }

  private succeeded(who: string): LoginResult {
    this.tries.delete(who);
    return { ok: true };
  }

  /** Counts a wrong try; returns the answer if the address now has to wait. */
  private failed(who: string, now: number, password: boolean): LoginResult | null {
    const entry = this.tries.get(who) ?? { failures: 0, lockedUntil: 0, lastAt: now };
    entry.failures++;
    entry.lastAt = now;
    if (entry.failures >= FREE_TRIES) {
      entry.lockedUntil = now + Math.min(MAX_LOCK_MS, FIRST_LOCK_MS * 2 ** (entry.failures - FREE_TRIES));
    }
    // Most recent last, so the oldest are forgotten first.
    this.tries.delete(who);
    this.tries.set(who, entry);
    if (this.tries.size > MAX_TRACKED) this.tries.delete(this.tries.keys().next().value!);

    if (password) {
      this.failedLogins++;
      this.recentFailures = this.recentFailures.filter((t) => t > now - GLOBAL_WINDOW_MS);
      this.recentFailures.push(now);
      if (this.recentFailures.length >= GLOBAL_MAX_FAILURES) {
        this.pausedUntil = now + GLOBAL_PAUSE_MS;
        this.recentFailures = [];
      }
      this.onChange();
    }
    return entry.lockedUntil > now ? tooMany(entry.lockedUntil - now) : null;
  }

  private forgetOld(now: number): void {
    for (const [who, entry] of this.tries) {
      if (entry.lastAt > now - FORGET_AFTER_MS) break;
      this.tries.delete(who);
    }
  }
}

function tooMany(wait: number): LoginResult {
  return { ok: false, status: 429, error: `Too many wrong tries. Try again in ${minutes(wait)}.`, retryAfterMs: wait };
}

function minutes(ms: number): string {
  const n = Math.max(1, Math.ceil(ms / 60_000));
  return n === 1 ? 'a minute' : `${n} minutes`;
}
