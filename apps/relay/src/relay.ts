import { createServer, STATUS_CODES, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { ResponseCache, MAX_ENTRY_BYTES } from './cache.ts';
import { clientIp, ipKey } from './client-ip.ts';
import { Gate, OFFLINE_MESSAGE } from './gate.ts';
import { safeEqual } from './keys.ts';
import { offlinePage } from './offline-page.ts';
import * as P from './protocol.ts';

export interface RelayOptions {
  /** The secret AudioBadger proves itself with (RELAY_KEY). */
  key: string;
  /** How many proxies in front of the relay add to X-Forwarded-For (see clientIp). */
  trustProxyHops?: number;
  cacheBytes?: number;
  now?: () => number;
  log?: (message: string) => void;
}

export interface Relay {
  readonly server: Server;
  close(): Promise<void>;
}

const AGENT_MAX_PAYLOAD = 16 * 1024 * 1024;
/** Guests' sockets only receive; anything they send is small. */
const GUEST_MAX_PAYLOAD = 64 * 1024;
/**
 * An upload waits while this much is queued for AudioBadger, so the relay holds only a little of a
 * file at a time, and state updates don't wait long behind it.
 */
const HIGH_WATER = 1024 * 1024;
/** A request ends after this long without anything moving either way (also while AudioBadger works on the answer). */
const IDLE_TIMEOUT_MS = 60_000;
const HELLO_TIMEOUT_MS = 10_000;
const WS_OPEN_TIMEOUT_MS = 15_000;
const AGENT_PING_MS = 15_000;
/** Hosting platforms drop connections idle for about a minute; the party sends updates less often when nothing happens. */
const GUEST_PING_MS = 25_000;
/** Requests and sockets open at once from one address. Phone carriers put many people behind one address. */
const MAX_STREAMS_PER_IP = 64;
const SESSION_DAYS = 30;
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);

const LOGIN_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const OFFLINE_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'";

interface Agent {
  ws: WebSocket;
  info: P.PartyInfo;
  alive: boolean;
}

interface HttpStream {
  kind: 'http';
  id: number;
  who: string;
  agent: Agent;
  target: string;
  method: string;
  req: IncomingMessage;
  res: ServerResponse;
  timer: NodeJS.Timeout | null;
  done: boolean;
  /** Collected for the cache while AudioBadger said the response can be kept. */
  keep: { status: number; headers: P.Headers; chunks: Buffer[]; bytes: number } | null;
}

interface WsStream {
  kind: 'ws';
  id: number;
  who: string;
  agent: Agent;
  /** The guest's connection, until AudioBadger has opened its side. */
  pending: { req: IncomingMessage; socket: Duplex; head: Buffer } | null;
  guest: WebSocket | null;
  /** Messages from AudioBadger before the guest's side is open. */
  queued: { data: Buffer; binary: boolean }[];
  alive: boolean;
  timer: NodeJS.Timeout | null;
}

type Stream = HttpStream | WsStream;

/**
 * The relay: AudioBadger connects to it, guests use the party through it. See protocol.ts for
 * how the two talk, and README for running one.
 */
export function createRelay(options: RelayOptions): Relay {
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const hops = options.trustProxyHops ?? 1;
  const cache = new ResponseCache(options.cacheBytes ?? 32 * 1024 * 1024);
  const gate = new Gate({ relayKey: options.key, now, onChange: () => sendStats() });
  const streams = new Map<number, Stream>();
  const perIp = new Map<string, number>();
  let agent: Agent | null = null;
  let nextId = 1;
  let warnedProxy = false;

  const agentServer = new WebSocketServer({ noServer: true, maxPayload: AGENT_MAX_PAYLOAD, perMessageDeflate: { threshold: 1024 } });
  const guestServer = new WebSocketServer({ noServer: true, maxPayload: GUEST_MAX_PAYLOAD, perMessageDeflate: false });

  // A mistake in handling one request mustn't take the party down for everyone.
  const server = createServer((req, res) => {
    handleRequest(req, res).catch((err: unknown) => {
      log(`Request failed: ${(err as Error).message}`);
      if (!res.headersSent) json(res, 500, { error: 'Something went wrong.' });
      else res.destroy();
    });
  });
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    try {
      handleUpgrade(req, socket, head);
    } catch (err) {
      log(`WebSocket failed: ${(err as Error).message}`);
      socket.destroy();
    }
  });
  // Uploads from slow phones take long: the idle timers end requests that are stuck instead.
  server.requestTimeout = 0;
  // Longer than the hosting platform's proxy keeps idle connections, so it never reuses one we closed.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.maxConnections = 4000;

  const agentPing = setInterval(() => {
    const a = agent;
    if (!a) return;
    if (!a.alive) return a.ws.terminate();
    a.alive = false;
    a.ws.ping();
  }, AGENT_PING_MS);
  const guestPing = setInterval(() => {
    for (const s of streams.values()) {
      if (s.kind !== 'ws' || !s.guest) continue;
      if (!s.alive) s.guest.terminate();
      else {
        s.alive = false;
        s.guest.ping();
      }
    }
  }, GUEST_PING_MS);

  // ---------- guests' requests ----------

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    req.on('error', () => {});
    res.on('error', () => {});
    const url = req.url ?? '';
    if (P.pathOf(url) === P.HEALTH_PATH) return text(res, 200, 'ok');
    const target = P.canonicalPath(url);
    if (!target) return json(res, 400, { error: 'Bad request.' });
    const path = P.pathOf(target);
    if (path === P.LOGIN_PATH) return handleLogin(req, res);
    if (path === P.AGENT_PATH) return json(res, 426, { error: 'Connect with a WebSocket.' });

    const a = agent;
    if (!a) {
      if (isDocument(req)) return page(res, 503, offlinePage(), OFFLINE_CSP);
      return json(res, 503, { error: OFFLINE_MESSAGE });
    }
    if (!gate.isSession(readCookie(req, P.RELAY_COOKIE))) {
      if (isDocument(req)) return page(res, 200, a.info.loginPage, LOGIN_CSP);
      return json(res, 401, { error: 'Enter the party’s password first.', relayLogin: true });
    }
    if (P.isBlocked(target, a.info.policy)) return json(res, 404, { error: 'Not found.' });
    const method = req.method ?? 'GET';
    if (!METHODS.has(method)) return json(res, 405, { error: 'Method not allowed.' });
    if (method === 'GET') {
      const hit = cache.get(target);
      if (hit) return serveCached(req, res, hit);
    }
    forward(req, res, a, target, method);
  }

  function forward(req: IncomingMessage, res: ServerResponse, a: Agent, target: string, method: string): void {
    noticeMissingProxy(req);
    const ip = clientIp(req, hops);
    const who = ipKey(ip);
    if ((perIp.get(who) ?? 0) >= MAX_STREAMS_PER_IP) return json(res, 429, { error: 'Too many requests at once.' });
    const cap = P.bodyCap(target, a.info.policy);
    if (Number(req.headers['content-length'] ?? 0) > cap) return tooLarge(req, res);

    const s: HttpStream = { kind: 'http', id: nextId++, who, agent: a, target, method, req, res, timer: null, done: false, keep: null };
    open(s);
    sendAgent(a, { type: 'req', id: s.id, method, path: target, headers: forwardedHeaders(req, P.REQUEST_HEADERS), clientIp: ip });
    touch(s);

    let received = 0;
    req.on('data', (chunk: Buffer) => {
      if (s.done) return;
      received += chunk.byteLength;
      if (received > cap) {
        failHttp(s, 413, 'That’s too large.');
        return;
      }
      sendFrame(a, P.FRAME_BODY, s.id, chunk);
      touch(s);
      if (a.ws.bufferedAmount > HIGH_WATER) {
        req.pause();
        whenDrained(a, s, () => req.resume());
      }
    });
    req.on('end', () => {
      if (!s.done) sendAgent(a, { type: 'end', id: s.id });
    });
    // The guest went away (or the response is done, which finish() handled first).
    res.on('close', () => {
      if (s.done) return;
      finish(s);
      sendAgent(a, { type: 'abort', id: s.id });
    });
  }

  function serveCached(req: IncomingMessage, res: ServerResponse, hit: { status: number; headers: P.Headers; body: Buffer }): void {
    const etag = hit.headers['etag'];
    if (typeof etag === 'string' && req.headers['if-none-match'] === etag) {
      res.writeHead(304, P.pickHeaders(hit.headers, ['etag', 'cache-control', 'last-modified']));
      res.end();
      return;
    }
    res.writeHead(hit.status, hit.headers);
    res.end(hit.body);
  }

  async function handleLogin(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });
    // Only the login page itself: other websites can't make their visitors' browsers guess.
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: 'Send JSON.' });
    if (!sameOrigin(req)) return json(res, 403, { error: 'Log in on the party’s own page.' });
    const body = await readBody(req, 4096);
    if (body === null) return tooLarge(req, res);
    let attempt: unknown;
    try {
      attempt = JSON.parse(body);
    } catch {
      return json(res, 400, { error: 'Bad request.' });
    }
    if (typeof attempt !== 'object' || attempt === null) return json(res, 400, { error: 'Bad request.' });
    const ip = clientIp(req, hops);
    const result = gate.login(ip, attempt);
    if (!result.ok) {
      if (result.status === 429) log(`Wrong passwords from ${ip}: it has to wait`);
      if (result.retryAfterMs) res.setHeader('retry-after', String(Math.ceil(result.retryAfterMs / 1000)));
      return json(res, result.status, { error: result.error });
    }
    const secure = isHttps(req) ? '; Secure' : '';
    res.setHeader('set-cookie', `${P.RELAY_COOKIE}=${gate.session()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`);
    json(res, 200, { ok: true });
  }

  // ---------- guests' WebSockets ----------

  function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => {});
    const url = req.url ?? '';
    if (P.pathOf(url) === P.AGENT_PATH) return acceptAgent(req, socket, head);
    const target = P.canonicalPath(url);
    if (!target) return refuse(socket, 400);
    const a = agent;
    if (!a) return closeAtOnce(req, socket, head, P.CLOSE_PARTY_OFFLINE, OFFLINE_MESSAGE);
    if (!gate.isSession(readCookie(req, P.RELAY_COOKIE))) return closeAtOnce(req, socket, head, P.CLOSE_LOGIN_NEEDED, 'Log in first.');
    if (P.isBlocked(target, a.info.policy) || !a.info.policy.webSocketPaths.includes(P.pathOf(target))) return refuse(socket, 404);
    noticeMissingProxy(req);
    const ip = clientIp(req, hops);
    const who = ipKey(ip);
    if ((perIp.get(who) ?? 0) >= MAX_STREAMS_PER_IP) return refuse(socket, 429);

    const s: WsStream = { kind: 'ws', id: nextId++, who, agent: a, pending: { req, socket, head }, guest: null, queued: [], alive: true, timer: null };
    open(s);
    // The guest's side opens once AudioBadger's has, so a refusal there is an HTTP error here.
    s.timer = setTimeout(() => {
      finish(s);
      refuse(socket, 504);
      sendAgent(a, { type: 'ws-close', id: s.id });
    }, WS_OPEN_TIMEOUT_MS);
    socket.on('close', () => {
      if (!s.pending || !streams.has(s.id)) return;
      finish(s);
      sendAgent(a, { type: 'ws-close', id: s.id });
    });
    sendAgent(a, { type: 'ws-open', id: s.id, path: target, headers: forwardedHeaders(req, P.WEBSOCKET_HEADERS), clientIp: ip });
  }

  function openGuestSide(s: WsStream): void {
    const pending = s.pending;
    if (!pending) return;
    s.pending = null;
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    guestServer.handleUpgrade(pending.req, pending.socket, pending.head, (ws) => {
      ws.on('error', () => {});
      if (!streams.has(s.id)) return ws.close();
      s.guest = ws;
      ws.on('pong', () => (s.alive = true));
      ws.on('message', (data, binary) => {
        s.alive = true;
        sendFrame(s.agent, binary ? P.FRAME_WS_BINARY : P.FRAME_WS_TEXT, s.id, toBuffer(data));
      });
      ws.on('close', (code, reason) => {
        if (!streams.has(s.id)) return;
        finish(s);
        sendAgent(s.agent, { type: 'ws-close', id: s.id, code: P.sendableCloseCode(code), reason: reason.toString() });
      });
      for (const m of s.queued.splice(0)) toGuest(s, m.data, m.binary);
    });
  }

  function toGuest(s: WsStream, data: Buffer, binary: boolean): void {
    if (!s.guest) {
      s.queued.push({ data, binary });
      return;
    }
    if (s.guest.readyState !== WebSocket.OPEN) return;
    // A phone that can't keep up is dropped rather than filling the relay's memory; it reconnects.
    if (s.guest.bufferedAmount > HIGH_WATER) return s.guest.terminate();
    s.guest.send(data, { binary });
  }

  function closeGuest(s: WsStream, code: number | undefined, reason?: string): void {
    finish(s);
    if (s.pending) return refuse(s.pending.socket, 502);
    const sendable = P.sendableCloseCode(code);
    if (sendable === undefined) s.guest?.close();
    else s.guest?.close(sendable, P.closeReason(reason));
  }

  /** Completes the handshake only to close with a code the app understands (log in, party offline). */
  function closeAtOnce(req: IncomingMessage, socket: Duplex, head: Buffer, code: number, reason: string): void {
    guestServer.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => {});
      ws.close(code, reason);
    });
  }

  // ---------- AudioBadger ----------

  function acceptAgent(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const auth = req.headers.authorization ?? '';
    const presented = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!presented || !safeEqual(presented, options.key)) {
      log(`Refused an AudioBadger with the wrong relay key, from ${clientIp(req, hops)}`);
      return refuse(socket, 401);
    }
    agentServer.handleUpgrade(req, socket, head, onAgentSocket);
  }

  function onAgentSocket(ws: WebSocket): void {
    ws.on('error', () => {});
    let me: Agent | null = null;
    const helloTimer = setTimeout(() => ws.close(P.CLOSE_REFUSED, 'AudioBadger didn’t say hello.'), HELLO_TIMEOUT_MS);
    ws.on('pong', () => {
      if (me) me.alive = true;
    });
    ws.on('message', (data, binary) => {
      if (!me) {
        const msg = binary ? null : parse(data);
        const problem = helloProblem(msg);
        if (problem) return ws.close(P.CLOSE_REFUSED, P.closeReason(problem));
        clearTimeout(helloTimer);
        const hello = msg as Extract<P.AgentMessage, { type: 'hello' }>;
        me = { ws, alive: true, info: { partyName: hello.partyName, password: hello.password, loginPage: hello.loginPage, policy: hello.policy } };
        takeOver(me);
        return;
      }
      if (agent !== me) return;
      try {
        if (binary) onAgentFrame(toBuffer(data));
        else {
          const msg = parse(data);
          if (msg) onAgentMessage(me, msg as P.AgentMessage);
        }
      } catch (err) {
        log(`Couldn’t use a message from AudioBadger: ${(err as Error).message}`);
      }
    });
    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (me && agent === me) dropAgent('AudioBadger disconnected');
    });
  }

  function takeOver(a: Agent): void {
    const old = agent;
    if (old) {
      dropAgent('Another AudioBadger took over');
      old.ws.close(P.CLOSE_REPLACED, 'Another AudioBadger took over this relay.');
    }
    agent = a;
    cache.clear();
    gate.setPassword(a.info.password);
    sendAgent(a, { type: 'welcome' });
    sendStats();
    log(`AudioBadger connected: ${a.info.partyName}`);
  }

  function dropAgent(why: string): void {
    const a = agent;
    if (!a) return;
    agent = null;
    gate.setPassword(null);
    cache.clear();
    for (const s of [...streams.values()]) {
      if (s.agent !== a) continue;
      if (s.kind === 'http') failHttp(s, 502, OFFLINE_MESSAGE);
      else closeGuest(s, P.CLOSE_PARTY_OFFLINE, OFFLINE_MESSAGE);
    }
    log(why);
  }

  function onAgentMessage(a: Agent, msg: P.AgentMessage): void {
    switch (msg.type) {
      case 'update': {
        const { type: _, ...patch } = msg;
        const info = { ...a.info, ...patch };
        if (infoProblem(info)) return;
        const passwordChanged = P.normalizePassword(info.password) !== P.normalizePassword(a.info.password);
        a.info = info;
        if (passwordChanged) {
          gate.setPassword(info.password);
          // Their sessions were for the old password.
          for (const s of [...streams.values()]) if (s.kind === 'ws') closeGuest(s, P.CLOSE_LOGIN_NEEDED, 'The password changed.');
        }
        return;
      }
      case 'unlock':
        return gate.unlock();
      case 'res': {
        const s = streams.get(msg.id);
        if (s?.kind !== 'http' || s.res.headersSent) return;
        if (!Number.isInteger(msg.status) || msg.status < 200 || msg.status > 599) return failHttp(s, 502, 'The party couldn’t answer.');
        const headers = P.pickHeaders(msg.headers, P.RESPONSE_HEADERS);
        if (msg.cache && s.method === 'GET' && msg.status === 200 && ResponseCache.canKeep(headers)) {
          s.keep = { status: msg.status, headers, chunks: [], bytes: 0 };
        }
        s.res.writeHead(msg.status, headers);
        return touch(s);
      }
      case 'end': {
        const s = streams.get(msg.id);
        if (s?.kind !== 'http') return;
        finish(s);
        s.res.end();
        if (s.keep) cache.set(s.target, { status: s.keep.status, headers: s.keep.headers, body: Buffer.concat(s.keep.chunks) });
        return;
      }
      case 'abort': {
        const s = streams.get(msg.id);
        if (s?.kind === 'http') failHttp(s, 502, 'The party couldn’t answer.', false);
        return;
      }
      case 'ws-ready': {
        const s = streams.get(msg.id);
        if (s?.kind === 'ws') openGuestSide(s);
        return;
      }
      case 'ws-close': {
        const s = streams.get(msg.id);
        if (s?.kind === 'ws') closeGuest(s, msg.code, msg.reason);
        return;
      }
    }
  }

  function onAgentFrame(data: Buffer): void {
    const frame = P.decodeFrame(data);
    if (!frame) return;
    const s = streams.get(frame.id);
    if (!s) return;
    const payload = Buffer.from(frame.payload.buffer, frame.payload.byteOffset, frame.payload.byteLength);
    if (s.kind === 'http' && frame.kind === P.FRAME_BODY) {
      if (!s.res.headersSent) return;
      s.res.write(payload);
      if (s.keep) {
        s.keep.bytes += payload.byteLength;
        // Copied: the frame's memory belongs to the WebSocket library.
        if (s.keep.bytes > MAX_ENTRY_BYTES) s.keep = null;
        else s.keep.chunks.push(Buffer.from(payload));
      }
      touch(s);
    } else if (s.kind === 'ws' && frame.kind !== P.FRAME_BODY) {
      toGuest(s, Buffer.from(payload), frame.kind === P.FRAME_WS_BINARY);
    }
  }

  function sendStats(): void {
    if (agent) sendAgent(agent, { type: 'stats', failedLogins: gate.failedLogins, lockedUntil: gate.lockedUntil() });
  }

  // ---------- streams ----------

  function open(s: Stream): void {
    streams.set(s.id, s);
    perIp.set(s.who, (perIp.get(s.who) ?? 0) + 1);
  }

  function finish(s: Stream): void {
    if (s.kind === 'http') s.done = true;
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    if (!streams.delete(s.id)) return;
    const n = (perIp.get(s.who) ?? 1) - 1;
    if (n <= 0) perIp.delete(s.who);
    else perIp.set(s.who, n);
  }

  function touch(s: HttpStream): void {
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => failHttp(s, 504, 'The party took too long to answer.'), IDLE_TIMEOUT_MS);
  }

  function failHttp(s: HttpStream, status: number, message: string, tellAgent = true): void {
    if (s.done) return;
    finish(s);
    if (tellAgent && agent === s.agent) sendAgent(s.agent, { type: 'abort', id: s.id });
    if (!s.res.headersSent) {
      json(s.res, status, { error: message });
      drainThenClose(s.req);
    } else s.res.destroy();
  }

  function whenDrained(a: Agent, s: HttpStream, resume: () => void): void {
    const check = () => {
      if (s.done || agent !== a) return;
      if (a.ws.bufferedAmount <= HIGH_WATER / 2) resume();
      else setTimeout(check, 10);
    };
    setTimeout(check, 10);
  }

  // ---------- helpers ----------

  function sendAgent(a: Agent, msg: P.RelayMessage): void {
    if (a.ws.readyState === WebSocket.OPEN) a.ws.send(JSON.stringify(msg));
  }

  function sendFrame(a: Agent, kind: P.FrameKind, id: number, payload: Uint8Array): void {
    if (a.ws.readyState === WebSocket.OPEN) a.ws.send(P.encodeFrame(kind, id, payload), { binary: true, compress: false });
  }

  function isHttps(req: IncomingMessage): boolean {
    if ((req.socket as { encrypted?: boolean }).encrypted) return true;
    if (hops <= 0) return false;
    const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',').pop()?.trim();
    return proto === 'https';
  }

  function noticeMissingProxy(req: IncomingMessage): void {
    if (warnedProxy || hops <= 0 || req.headers['x-forwarded-for']) return;
    warnedProxy = true;
    log('Requests arrive without X-Forwarded-For: if nothing sits in front of the relay, set TRUST_PROXY_HOPS=0.');
  }

  return {
    server,
    async close() {
      clearInterval(agentPing);
      clearInterval(guestPing);
      agent?.ws.terminate();
      for (const s of streams.values()) if (s.kind === 'ws') s.guest?.terminate();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

// ---------- requests and responses ----------

/** A page load in a browser (rather than a request from the app's code). */
function isDocument(req: IncomingMessage): boolean {
  if (req.method !== 'GET') return false;
  const dest = req.headers['sec-fetch-dest'];
  if (dest) return dest === 'document';
  return String(req.headers.accept ?? '').includes('text/html');
}

function sameOrigin(req: IncomingMessage): boolean {
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin') return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function readCookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return undefined;
}

/** The guest's headers AudioBadger gets: only the listed ones, and never the relay's own cookie. */
function forwardedHeaders(req: IncomingMessage, names: readonly string[]): P.Headers {
  const headers = P.pickHeaders(req.headers, names);
  if (typeof headers.cookie === 'string') {
    const kept = headers.cookie
      .split(';')
      .map((c) => c.trim())
      .filter((c) => c && !c.startsWith(`${P.RELAY_COOKIE}=`))
      .join('; ');
    if (kept) headers.cookie = kept;
    else delete headers.cookie;
  }
  return headers;
}

function readBody(req: IncomingMessage, max: number): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size > max) resolve(null);
      else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(null));
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(data) });
  res.end(data);
}

function text(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

function page(res: ServerResponse, status: number, html: string, csp: string): void {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': csp,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(html);
}

function tooLarge(req: IncomingMessage, res: ServerResponse): void {
  json(res, 413, { error: 'That’s too large.' });
  drainThenClose(req);
}

/** How long a browser may go on sending a body after it was answered. */
const DRAIN_MS = 2000;

/**
 * After answering before the body has all arrived: read on, discarding it, for a moment, so the
 * browser sees the answer. Closing at once would reset the connection while it's still sending,
 * and it would show a network error instead. Closes if it's still sending after that.
 */
function drainThenClose(req: IncomingMessage): void {
  if (req.readableEnded) return;
  req.resume();
  const timer = setTimeout(() => req.socket.destroy(), DRAIN_MS);
  timer.unref();
  req.once('end', () => clearTimeout(timer));
}

function refuse(socket: Duplex, status: number): void {
  if (socket.destroyed) return;
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ''}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

// ---------- messages from AudioBadger ----------

function parse(data: RawData): unknown {
  try {
    return JSON.parse(toBuffer(data).toString('utf8'));
  } catch {
    return null;
  }
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function helloProblem(msg: unknown): string | null {
  if (typeof msg !== 'object' || msg === null || (msg as { type?: unknown }).type !== 'hello') return 'Expected hello.';
  const hello = msg as Extract<P.AgentMessage, { type: 'hello' }>;
  if (hello.protocol !== P.PROTOCOL_VERSION) {
    return hello.protocol > P.PROTOCOL_VERSION
      ? 'This relay is older than AudioBadger: update the relay.'
      : 'This relay is newer than AudioBadger: update AudioBadger.';
  }
  return infoProblem(hello);
}

function infoProblem(info: Partial<P.PartyInfo>): string | null {
  const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string');
  const p = info.policy;
  if (typeof info.partyName !== 'string' || info.partyName.length > 200) return 'Bad party name.';
  if (typeof info.password !== 'string' || P.normalizePassword(info.password).length < P.MIN_PASSWORD_LENGTH) {
    return `The password needs at least ${P.MIN_PASSWORD_LENGTH} letters.`;
  }
  if (typeof info.loginPage !== 'string' || info.loginPage.length > 256 * 1024) return 'Bad login page.';
  if (
    typeof p !== 'object' ||
    p === null ||
    !strings(p.blockedPrefixes) ||
    !strings(p.webSocketPaths) ||
    typeof p.bodyCaps?.default !== 'number' ||
    typeof p.bodyCaps.paths !== 'object' ||
    !Object.values(p.bodyCaps.paths).every((n) => typeof n === 'number')
  ) {
    return 'Bad route policy.';
  }
  return null;
}
