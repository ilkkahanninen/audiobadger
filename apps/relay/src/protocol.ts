/**
 * How AudioBadger and the relay talk, and what the guest app needs to know about the relay.
 *
 * AudioBadger keeps one WebSocket open to the relay (the "agent link"). Guests' requests and
 * WebSockets travel through it as numbered streams: control messages are JSON text frames,
 * bodies and WebSocket messages are binary frames (see encodeFrame).
 *
 * No Node imports here: the web app imports this module too.
 */

/** Raised whenever the messages change in a way the other side can't understand. */
export const PROTOCOL_VERSION = 1;

export const AGENT_PATH = '/_relay/agent';
export const LOGIN_PATH = '/_relay/login';
export const HEALTH_PATH = '/_relay/health';

/** The relay's session cookie; never passed on to AudioBadger. */
export const RELAY_COOKIE = 'ba_relay';
/** Set on every request AudioBadger gets through the relay. */
export const RELAYED_HEADER = 'x-badger-relay';

/** WebSocket close codes. */
export const CLOSE_LOGIN_NEEDED = 4401;
export const CLOSE_PARTY_OFFLINE = 4503;
/** The agent link: another AudioBadger with the same key took over. */
export const CLOSE_REPLACED = 4409;
/** The agent link: the relay can't use what AudioBadger sent (e.g. another protocol version). */
export const CLOSE_REFUSED = 4400;

export type Headers = Record<string, string | string[]>;

/** What guests may reach through the relay, sent by AudioBadger so the relay needs no update when routes change. */
export interface RoutePolicy {
  /** Paths starting with these are refused. */
  blockedPrefixes: string[];
  /** The only paths WebSockets may open. */
  webSocketPaths: string[];
  /** Largest request body in bytes, by path; `default` for the rest. */
  bodyCaps: { default: number; paths: Record<string, number> };
}

export interface PartyInfo {
  partyName: string;
  /** What guests type to get in. */
  password: string;
  /** The page logged-out guests get: self-contained HTML, made by AudioBadger. */
  loginPage: string;
  policy: RoutePolicy;
}

/** AudioBadger → relay */
export type AgentMessage =
  | ({ type: 'hello'; protocol: number } & PartyInfo)
  | ({ type: 'update' } & Partial<PartyInfo>)
  /** Allow password logins again after too many wrong tries. */
  | { type: 'unlock' }
  | { type: 'res'; id: number; status: number; headers: Headers; cache: boolean }
  | { type: 'end'; id: number }
  | { type: 'abort'; id: number }
  | { type: 'ws-ready'; id: number }
  | { type: 'ws-close'; id: number; code?: number; reason?: string };

/** Relay → AudioBadger */
export type RelayMessage =
  | { type: 'welcome' }
  | { type: 'req'; id: number; method: string; path: string; headers: Headers; clientIp: string }
  | { type: 'end'; id: number }
  | { type: 'abort'; id: number }
  | { type: 'ws-open'; id: number; path: string; headers: Headers; clientIp: string }
  | { type: 'ws-close'; id: number; code?: number; reason?: string }
  | { type: 'stats'; failedLogins: number; lockedUntil: number | null };

// ---------- binary frames ----------

export const FRAME_BODY = 1;
export const FRAME_WS_TEXT = 2;
export const FRAME_WS_BINARY = 3;
export type FrameKind = typeof FRAME_BODY | typeof FRAME_WS_TEXT | typeof FRAME_WS_BINARY;

/** A binary frame: 1 byte kind, the stream id as a 32-bit number, then the payload. */
export function encodeFrame(kind: FrameKind, id: number, payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(5 + payload.byteLength);
  frame[0] = kind;
  new DataView(frame.buffer).setUint32(1, id);
  frame.set(payload, 5);
  return frame;
}

export function decodeFrame(frame: Uint8Array): { kind: FrameKind; id: number; payload: Uint8Array } | null {
  if (frame.byteLength < 5) return null;
  const kind = frame[0];
  if (kind !== FRAME_BODY && kind !== FRAME_WS_TEXT && kind !== FRAME_WS_BINARY) return null;
  const id = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(1);
  return { kind, id, payload: frame.subarray(5) };
}

// ---------- paths ----------

/**
 * The request target if it's a plain path the app could have made: it starts with one `/`, and
 * its path has no `%` escapes, backslashes, empty or dot segments, spaces or control characters.
 * The app never makes such paths, and they could be read differently by the relay and the laptop
 * (`/%61pi/…` is `/api/…` to the laptop). The query is left as it is.
 */
export function canonicalPath(target: string | undefined): string | null {
  if (!target || !target.startsWith('/') || target.startsWith('//')) return null;
  if (!/^[\x21-\x7e]*$/.test(target)) return null;
  const path = pathOf(target);
  if (/[%\\]/.test(path) || path.includes('//')) return null;
  if (path.split('/').some((segment) => segment === '.' || segment === '..')) return null;
  return target;
}

/** The path of a request target, without its query. */
export function pathOf(target: string): string {
  const q = target.indexOf('?');
  return q === -1 ? target : target.slice(0, q);
}

export function isBlocked(target: string, policy: RoutePolicy): boolean {
  const path = pathOf(target);
  return policy.blockedPrefixes.some((prefix) => path.startsWith(prefix));
}

export function bodyCap(target: string, policy: RoutePolicy): number {
  return policy.bodyCaps.paths[pathOf(target)] ?? policy.bodyCaps.default;
}

// ---------- headers ----------

/** Request headers passed on to AudioBadger. Conditional and range requests aren't: the relay answers those from its cache. */
export const REQUEST_HEADERS = ['accept', 'accept-language', 'content-type', 'content-length', 'cookie', 'user-agent'];
/** Response headers passed on to guests. */
export const RESPONSE_HEADERS = [
  'cache-control',
  'content-disposition',
  'content-length',
  'content-type',
  'etag',
  'last-modified',
  'location',
  'retry-after',
  'set-cookie',
  'vary',
];
/** Headers of a guest's WebSocket request passed on to AudioBadger. */
export const WEBSOCKET_HEADERS = ['accept-language', 'cookie', 'user-agent'];

export function pickHeaders(headers: Record<string, string | string[] | undefined>, names: readonly string[]): Headers {
  const picked: Headers = {};
  for (const name of names) {
    const value = headers[name];
    if (value !== undefined) picked[name] = value;
  }
  return picked;
}

// ---------- WebSocket close codes ----------

/**
 * A close code that can be sent on: codes that only describe what happened (1005 no code, 1006
 * dropped, 1015 TLS) and invalid ones can't be, so the socket closes without one.
 */
export function sendableCloseCode(code: number | undefined): number | undefined {
  if (code === undefined) return undefined;
  const ok = (code >= 1000 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006) || (code >= 3000 && code <= 4999);
  return ok ? code : undefined;
}

/** A close reason fits in 123 bytes. */
export function closeReason(reason: string | undefined): string {
  if (!reason) return '';
  let r = reason;
  while (new TextEncoder().encode(r).byteLength > 123) r = r.slice(0, -1);
  return r;
}

// ---------- passwords ----------

/** Passwords are typed on phones: spaces around them and letter case don't matter. */
export function normalizePassword(password: string): string {
  return password.trim().toLowerCase();
}

/** A password needs at least this many characters. */
export const MIN_PASSWORD_LENGTH = 4;
