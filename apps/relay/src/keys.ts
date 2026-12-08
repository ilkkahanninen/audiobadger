import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { normalizePassword } from './protocol.ts';

/**
 * The key in the party screen's QR code (`#key=…`): it logs in like the password, but is long
 * enough that it can't be guessed. It changes with the password; AudioBadger and the relay both
 * work it out from the relay key, so it's never sent.
 */
export function joinKey(relayKey: string, password: string): string {
  return createHmac('sha256', relayKey).update(`join:v1:${normalizePassword(password)}`).digest('base64url').slice(0, 22);
}

/** The relay's session cookie for the password: changing the password logs everyone out. */
export function sessionToken(relayKey: string, password: string): string {
  return createHmac('sha256', relayKey).update(`session:v1:${normalizePassword(password)}`).digest('base64url');
}

/** Compares secrets without revealing through timing how much of them matched. */
export function safeEqual(a: string, b: string): boolean {
  const digest = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}
