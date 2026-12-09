import { request, type ClientRequest, type IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import WebSocket, { type RawData } from 'ws';
import * as P from '@badger/relay/protocol';

/** The relay's side of the link, as the proxy needs it. */
export interface Link {
  send(msg: P.AgentMessage): void;
  sendFrame(kind: P.FrameKind, id: number, payload: Uint8Array): void;
  /** Bytes waiting to go to the relay. */
  bufferedAmount(): number;
  /** Stop or restart reading from the relay (while AudioBadger can't take an upload fast enough). */
  pause(): void;
  resume(): void;
}

export interface LocalTarget {
  host: string;
  port: number;
}

/**
 * Where relayed requests go: AudioBadger's own server, always. Never Vite's dev server (the UI
 * port while developing): it answers by itself, without the checks in routes.ts, and serves any
 * file of the project.
 */
export function relayTarget(config: { host: string; port: number }): LocalTarget {
  return { host: config.host, port: config.port };
}

export interface LocalProxyOptions {
  /** Requests and sockets open at once; more are turned away. */
  maxStreams?: number;
}

/** A response waits while this much is queued for the relay. */
const HIGH_WATER = 1024 * 1024;
/** An upload AudioBadger stops reading for this long is given up, so it can't hold up everyone else. */
const STALL_MS = 30_000;
/** Plenty for a party: each guest keeps one socket open, and makes a few short requests. */
const MAX_STREAMS = 1000;
/** The methods guests' requests use; the relay passes on no others. */
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
/** Characters Node accepts in a header value; anything else would make it throw. */
const BAD_HEADER_VALUE = /[^\t\x20-\x7e\x80-\xff]/;

interface HttpStream {
  kind: 'http';
  req: ClientRequest;
  res: IncomingMessage | null;
  stall: NodeJS.Timeout | null;
}

interface WsStream {
  kind: 'ws';
  ws: WebSocket;
}

/**
 * Plays guests' requests and WebSockets from the relay against AudioBadger's own server, as if a
 * guest on the Wi-Fi had made them, and sends the answers back. Each is marked as relayed, so the
 * server never takes them for the laptop itself, and lets them reach only what guests may use (see
 * relayedAllowed in routes.ts).
 *
 * The relay is someone else's server, so its messages are checked here: whatever it sends, it
 * can't crash AudioBadger, reach anything but AudioBadger's own server, or open endless requests.
 */
export class LocalProxy {
  private readonly streams = new Map<number, HttpStream | WsStream>();
  private readonly stalled = new Set<number>();
  private readonly hostHeader: string;
  private readonly target: LocalTarget;
  private readonly link: Link;
  private readonly maxStreams: number;

  constructor(target: LocalTarget, link: Link, options: LocalProxyOptions = {}) {
    this.target = { host: localHost(target.host), port: target.port };
    this.link = link;
    this.maxStreams = options.maxStreams ?? MAX_STREAMS;
    this.hostHeader = `${isIP(this.target.host) === 6 ? `[${this.target.host}]` : this.target.host}:${target.port}`;
  }

  handle(msg: P.RelayMessage): void {
    if (!isStreamId((msg as { id?: unknown }).id)) return;
    switch (msg.type) {
      case 'req':
        return this.open(msg);
      case 'end': {
        const s = this.streams.get(msg.id);
        if (s?.kind === 'http') s.req.end();
        return;
      }
      case 'abort':
        return this.drop(msg.id);
      case 'ws-open':
        return this.openWs(msg);
      case 'ws-close': {
        const s = this.streams.get(msg.id);
        if (s?.kind !== 'ws') return;
        this.streams.delete(msg.id);
        const code = P.sendableCloseCode(msg.code);
        if (s.ws.readyState === WebSocket.CONNECTING) s.ws.terminate();
        else if (code === undefined) s.ws.close();
        else s.ws.close(code, P.closeReason(msg.reason));
        return;
      }
      default:
        return;
    }
  }

  frame(kind: P.FrameKind, id: number, payload: Uint8Array): void {
    const s = this.streams.get(id);
    if (!s) return;
    if (s.kind === 'http' && kind === P.FRAME_BODY) {
      if (s.req.write(payload) || s.stall) return;
      // AudioBadger reads uploads more slowly than they arrive: stop reading from the relay meanwhile.
      this.stalled.add(id);
      this.link.pause();
      s.stall = setTimeout(() => {
        this.unstall(id);
        this.drop(id);
        this.link.send({ type: 'abort', id });
      }, STALL_MS);
      s.req.once('drain', () => {
        if (s.stall) clearTimeout(s.stall);
        s.stall = null;
        this.unstall(id);
      });
    } else if (s.kind === 'ws' && kind !== P.FRAME_BODY && s.ws.readyState === WebSocket.OPEN) {
      // AudioBadger isn't reading what this socket sends: end it rather than keep it all in memory.
      if (s.ws.bufferedAmount > HIGH_WATER) {
        this.drop(id);
        return this.link.send({ type: 'ws-close', id, code: 1013 });
      }
      s.ws.send(payload, { binary: kind === P.FRAME_WS_BINARY });
    }
  }

  /** The link to the relay is gone: so are its streams. */
  closeAll(): void {
    for (const id of [...this.streams.keys()]) this.drop(id);
    this.stalled.clear();
  }

  get size(): number {
    return this.streams.size;
  }

  private open(msg: Extract<P.RelayMessage, { type: 'req' }>): void {
    const { id } = msg;
    if (this.streams.has(id)) return;
    if (this.streams.size >= this.maxStreams) return this.fail(id, 503, 'The party is busy. Try again in a moment.');
    const path = typeof msg.path === 'string' ? P.canonicalPath(msg.path) : null;
    const headers = safeHeaders(msg.headers, P.REQUEST_HEADERS);
    if (!path || !headers || typeof msg.method !== 'string' || !METHODS.has(msg.method)) return this.fail(id, 400, 'Bad request.');
    let req: ClientRequest;
    try {
      req = request({
        host: this.target.host,
        port: this.target.port,
        method: msg.method,
        path,
        headers: { ...headers, ...this.marks(msg.clientIp) },
      });
    } catch {
      return this.fail(id, 400, 'Bad request.');
    }
    const s: HttpStream = { kind: 'http', req, res: null, stall: null };
    this.streams.set(id, s);

    req.on('response', (res) => {
      if (this.streams.get(id) !== s) return void res.destroy();
      s.res = res;
      const cacheControl = String(res.headers['cache-control'] ?? '');
      const cache = msg.method === 'GET' && res.statusCode === 200 && /\bpublic\b/.test(cacheControl) && !res.headers['set-cookie'];
      this.link.send({ type: 'res', id, status: res.statusCode ?? 502, headers: P.pickHeaders(res.headers, P.RESPONSE_HEADERS), cache });
      res.on('data', (chunk: Buffer) => {
        this.link.sendFrame(P.FRAME_BODY, id, chunk);
        if (this.link.bufferedAmount() > HIGH_WATER) {
          res.pause();
          this.whenDrained(id, () => res.resume());
        }
      });
      res.on('end', () => {
        if (this.streams.get(id) !== s) return;
        this.forget(id);
        this.link.send({ type: 'end', id });
      });
      res.on('error', () => {});
      res.on('close', () => {
        if (this.streams.get(id) !== s) return;
        // Closed before the end: the answer broke off.
        this.forget(id);
        this.link.send({ type: 'abort', id });
      });
    });
    req.on('error', () => {
      if (this.streams.get(id) !== s) return;
      if (s.res) {
        this.forget(id);
        this.link.send({ type: 'abort', id });
      } else {
        this.forget(id);
        this.fail(id, 502, 'The party couldn’t answer.');
      }
    });
  }

  private openWs(msg: Extract<P.RelayMessage, { type: 'ws-open' }>): void {
    const { id } = msg;
    if (this.streams.has(id)) return;
    if (this.streams.size >= this.maxStreams) return this.link.send({ type: 'ws-close', id, code: 1013 });
    const path = typeof msg.path === 'string' ? P.canonicalPath(msg.path) : null;
    const headers = safeHeaders(msg.headers, P.WEBSOCKET_HEADERS);
    if (!path || !headers) return this.link.send({ type: 'ws-close', id, code: 1008 });
    let ws: WebSocket;
    try {
      ws = new WebSocket(`ws://${this.hostHeader}${path}`, {
        headers: { ...headers, ...this.marks(msg.clientIp) },
        perMessageDeflate: false,
        handshakeTimeout: 10_000,
        // Guests' messages are small; the relay already refuses larger ones.
        maxPayload: 1024 * 1024,
      });
    } catch {
      return this.link.send({ type: 'ws-close', id, code: 1008 });
    }
    const s: WsStream = { kind: 'ws', ws };
    this.streams.set(id, s);
    ws.on('error', () => {});
    ws.on('open', () => {
      if (this.streams.get(id) === s) this.link.send({ type: 'ws-ready', id });
    });
    ws.on('message', (data: RawData, binary: boolean) => {
      if (this.streams.get(id) === s) this.link.sendFrame(binary ? P.FRAME_WS_BINARY : P.FRAME_WS_TEXT, id, toBuffer(data));
    });
    ws.on('close', (code, reason) => {
      if (this.streams.get(id) !== s) return;
      this.streams.delete(id);
      this.link.send({ type: 'ws-close', id, code: P.sendableCloseCode(code), reason: reason.toString() });
    });
  }

  /**
   * What tells AudioBadger the request came through the relay, and from whom. The address is only
   * informative: the marker is what keeps relayed requests away from the host controls.
   */
  private marks(clientIp: unknown): Record<string, string> {
    const ip = typeof clientIp === 'string' && isIP(clientIp) && !isLoopbackIp(clientIp) ? clientIp : '0.0.0.0';
    return { host: this.hostHeader, 'x-forwarded-for': ip, [P.RELAYED_HEADER]: '1' };
  }

  private fail(id: number, status: number, error: string): void {
    this.link.send({ type: 'res', id, status, headers: { 'content-type': 'application/json; charset=utf-8' }, cache: false });
    this.link.sendFrame(P.FRAME_BODY, id, Buffer.from(JSON.stringify({ error })));
    this.link.send({ type: 'end', id });
  }

  private drop(id: number): void {
    const s = this.streams.get(id);
    if (!s) return;
    this.forget(id);
    if (s.kind === 'http') {
      s.req.destroy();
      s.res?.destroy();
    } else s.ws.terminate();
  }

  private forget(id: number): void {
    const s = this.streams.get(id);
    if (s?.kind === 'http' && s.stall) {
      clearTimeout(s.stall);
      s.stall = null;
    }
    this.streams.delete(id);
    this.unstall(id);
  }

  private unstall(id: number): void {
    if (this.stalled.delete(id) && this.stalled.size === 0) this.link.resume();
  }

  private whenDrained(id: number, resume: () => void): void {
    const check = () => {
      if (!this.streams.has(id)) return;
      if (this.link.bufferedAmount() <= HIGH_WATER / 2) resume();
      else setTimeout(check, 10);
    };
    setTimeout(check, 10);
  }
}

/** Ids are what frames carry: whole numbers that fit in 32 bits. */
function isStreamId(id: unknown): id is number {
  return Number.isInteger(id) && (id as number) >= 0 && (id as number) <= 0xffffffff;
}

/** The listed headers, if all of them are strings Node accepts; null if any isn't. */
function safeHeaders(headers: unknown, names: readonly string[]): Record<string, string> | null {
  if (typeof headers !== 'object' || headers === null) return {};
  const picked: Record<string, string> = {};
  for (const name of names) {
    const value = (headers as Record<string, unknown>)[name];
    if (value === undefined) continue;
    if (typeof value !== 'string' || BAD_HEADER_VALUE.test(value)) return null;
    picked[name] = value;
  }
  return picked;
}

/** Where to reach a server listening on `host`: on every address means this machine too. */
function localHost(host: string): string {
  return host === '' || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
}

function isLoopbackIp(ip: string): boolean {
  return ip.startsWith('127.') || ip === '::1' || ip.startsWith('::ffff:127.');
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}
