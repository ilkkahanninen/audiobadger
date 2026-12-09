import { EventEmitter } from 'node:events';
import { BlockList, isIP } from 'node:net';
import WebSocket, { type RawData } from 'ws';
import type { RelayJoinView, RelayStatusView } from '@badger/shared';
import { joinKey } from '@badger/relay';
import * as P from '@badger/relay/protocol';
import { LocalProxy, type Link, type LocalTarget } from './local-proxy.ts';
import { loginPageHtml } from './login-page.ts';

export interface RelayConfig {
  enabled: boolean;
  /** As the host typed it: party.example.com, or a full address. */
  host: string;
  key: string;
  password: string;
  partyName: string;
  /** Largest upload Settings allow, in bytes. */
  maxUploadBytes: number;
}

interface Log {
  info(msg: string): void;
  warn(msg: string): void;
}

export interface RelayClientOptions {
  /** First wait before connecting again; it doubles up to maxRetryMs. */
  retryMs?: number;
  maxRetryMs?: number;
  /** Wait after the relay refused AudioBadger (another protocol version, say). */
  refusedRetryMs?: number;
  pingMs?: number;
}

const OFF: RelayStatusView = { state: 'off', error: null, failedLogins: 0, lockedUntil: null };

/** Requests that aren't uploads are small: the app's own API calls. */
const DEFAULT_BODY_CAP = 1_000_000;

/**
 * Keeps AudioBadger connected to the relay, so guests can use the party from anywhere, and hands
 * their requests to LocalProxy. Reconnects with growing waits when the connection is lost.
 */
export class RelayClient extends EventEmitter<{ changed: [] }> {
  private config: RelayConfig | null = null;
  private address: { url: string; agentUrl: string } | null = null;
  /** Which relay and key the connection is for: changing either connects again. */
  private linkId: string | null = null;
  private ws: WebSocket | null = null;
  private proxy: LocalProxy | null = null;
  private welcomed = false;
  private sentInfo = '';
  private attempt = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private current: RelayStatusView = OFF;
  private readonly target: LocalTarget;
  private readonly log: Log;
  private readonly opts: Required<RelayClientOptions>;

  constructor(target: LocalTarget, log: Log, opts: RelayClientOptions = {}) {
    super();
    this.target = target;
    this.log = log;
    this.opts = { retryMs: 1000, maxRetryMs: 30_000, refusedRetryMs: 60_000, pingMs: 15_000, ...opts };
  }

  status(): RelayStatusView {
    const { lockedUntil } = this.current;
    // The pause ends by itself; the relay doesn't say so.
    return lockedUntil !== null && lockedUntil <= Date.now() ? { ...this.current, lockedUntil: null } : this.current;
  }

  /** How guests join over the Internet, while the relay is connected. */
  join(): Omit<RelayJoinView, 'qrUrl'> | null {
    if (this.current.state !== 'connected' || !this.config || !this.address) return null;
    const { url } = this.address;
    return {
      url,
      host: url.replace(/^https:\/\//, ''),
      password: this.config.password,
      joinUrl: `${url}/#key=${joinKey(this.config.key, this.config.password)}`,
    };
  }

  /** Use these settings. Called on every settings change: reconnects only when the relay or key changes. */
  apply(config: RelayConfig): void {
    this.config = config;
    if (!config.enabled) {
      this.stop();
      return this.set(OFF);
    }
    const address = relayAddress(config.host);
    const problem = 'error' in address ? address.error : configProblem(config);
    if (problem || 'error' in address) {
      this.stop();
      return this.set({ ...OFF, state: 'error', error: problem });
    }
    const linkId = `${address.agentUrl}\n${config.key}`;
    if (linkId !== this.linkId || (!this.ws && !this.retryTimer)) {
      this.stop();
      this.linkId = linkId;
      this.address = address;
      this.attempt = 0;
      this.set({ ...OFF, state: 'connecting' });
      return this.connect();
    }
    if (this.welcomed) {
      const info = this.info();
      const json = JSON.stringify(info);
      if (json !== this.sentInfo) {
        this.sentInfo = json;
        this.send({ type: 'update', ...info });
        // The password may have changed: the party screen shows it.
        this.emit('changed');
      }
    } else if (this.current.state === 'error') {
      // Waiting after a refusal: new settings may fix it, so try now.
      this.stop();
      this.linkId = linkId;
      this.connect();
    }
  }

  /** Allow password logins again after too many wrong ones. */
  unlock(): void {
    if (this.welcomed) this.send({ type: 'unlock' });
  }

  close(): void {
    this.config = null;
    this.stop();
    this.set(OFF);
  }

  private connect(): void {
    const address = this.address;
    const config = this.config;
    if (!address || !config) return;
    this.retryTimer = null;
    const ws = new WebSocket(address.agentUrl, {
      headers: { authorization: `Bearer ${config.key}` },
      handshakeTimeout: 10_000,
      maxPayload: 16 * 1024 * 1024,
      perMessageDeflate: { threshold: 1024 },
    });
    this.ws = ws;
    this.welcomed = false;
    const link: Link = {
      send: (msg) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
      },
      sendFrame: (kind, id, payload) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(P.encodeFrame(kind, id, payload), { binary: true, compress: false });
      },
      bufferedAmount: () => ws.bufferedAmount,
      pause: () => ws.pause(),
      resume: () => ws.resume(),
    };
    const proxy = new LocalProxy(this.target, link);
    this.proxy = proxy;
    let alive = true;
    let lastError: string | null = null;

    ws.on('open', () => {
      const info = this.info();
      this.sentInfo = JSON.stringify(info);
      link.send({ type: 'hello', protocol: P.PROTOCOL_VERSION, ...info });
      this.pingTimer = setInterval(() => {
        if (!alive) return ws.terminate();
        alive = false;
        ws.ping();
      }, this.opts.pingMs);
    });
    ws.on('pong', () => (alive = true));
    ws.on('message', (data: RawData, binary: boolean) => {
      alive = true;
      // The relay is someone else's server: nothing it sends may take the party down.
      try {
        this.onMessage(proxy, address.url, data, binary);
      } catch (err) {
        this.log.warn(`Relay: ignored a message AudioBadger couldn’t use (${(err as Error).message})`);
      }
    });
    ws.on('error', (err) => (lastError = describeError(err, address.url)));
    ws.on('close', (code, reason) => {
      if (this.ws !== ws) return;
      const wasConnected = this.welcomed;
      this.dropSocket();
      let error = lastError ?? (wasConnected ? 'The connection to the relay was lost.' : 'Couldn’t connect to the relay.');
      let wait: number | null = Math.min(this.opts.maxRetryMs, this.opts.retryMs * 2 ** this.attempt++);
      if (code === P.CLOSE_REPLACED) {
        // Not taken back by itself: two laptops with the same key would take turns all night.
        error = 'Another AudioBadger took over this relay. Turn it off there, or save the settings here to take the relay back.';
        wait = null;
      } else if (code === P.CLOSE_REFUSED) {
        error = reason.toString() || 'The relay refused AudioBadger.';
        wait = this.opts.refusedRetryMs;
      }
      if (error !== this.current.error) this.log.warn(`Relay: ${error}`);
      this.set({ ...OFF, state: 'error', error });
      if (wait !== null) this.retryTimer = setTimeout(() => this.connect(), wait);
    });
  }

  private onMessage(proxy: LocalProxy, url: string, data: RawData, binary: boolean): void {
    if (binary) {
      const frame = P.decodeFrame(toBuffer(data));
      if (frame) proxy.frame(frame.kind, frame.id, frame.payload);
      return;
    }
    let msg: P.RelayMessage;
    try {
      msg = JSON.parse(toBuffer(data).toString('utf8')) as P.RelayMessage;
    } catch {
      return;
    }
    if (typeof msg !== 'object' || msg === null) return;
    if (msg.type === 'welcome') {
      this.welcomed = true;
      this.attempt = 0;
      this.log.info(`Guests can join over the Internet at ${url}`);
      this.set({ ...OFF, state: 'connected' });
    } else if (msg.type === 'stats') {
      const failedLogins = Number.isSafeInteger(msg.failedLogins) ? Math.max(0, msg.failedLogins) : 0;
      const lockedUntil = Number.isFinite(msg.lockedUntil) ? msg.lockedUntil : null;
      this.set({ ...this.current, failedLogins, lockedUntil });
    } else proxy.handle(msg);
  }

  private info(): P.PartyInfo {
    const config = this.config!;
    return {
      partyName: config.partyName,
      password: config.password,
      loginPage: loginPageHtml(config.partyName),
      policy: {
        // Host controls and the party screen stay on the laptop and its Wi-Fi.
        blockedPrefixes: ['/api/host/', '/api/display/', '/ws/host', '/ws/display'],
        webSocketPaths: ['/ws'],
        // Multipart adds a little to the file itself.
        bodyCaps: { default: DEFAULT_BODY_CAP, paths: { '/api/uploads': config.maxUploadBytes + DEFAULT_BODY_CAP } },
      },
    };
  }

  private send(msg: P.AgentMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private dropSocket(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    this.proxy?.closeAll();
    this.proxy = null;
    const ws = this.ws;
    this.ws = null;
    this.welcomed = false;
    if (ws && ws.readyState !== WebSocket.CLOSED) ws.terminate();
  }

  private stop(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.dropSocket();
    this.linkId = null;
  }

  private set(next: RelayStatusView): void {
    const changed = JSON.stringify(next) !== JSON.stringify(this.current);
    this.current = next;
    if (changed) this.emit('changed');
  }
}

/**
 * Where guests and AudioBadger reach the relay. Without a scheme it's https. Plain http is only
 * for a relay on this machine or the local network (trying one out): elsewhere the password and
 * guests' sessions would cross the Internet unprotected.
 */
export function relayAddress(input: string): { url: string; agentUrl: string } | { error: string } {
  let raw = input.trim();
  if (!raw) return { error: 'Enter the relay’s address.' };
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { error: 'The relay’s address isn’t valid. Enter it like party.example.com.' };
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.pathname !== '/' || u.search || u.hash || u.username || u.password) {
    return { error: 'Enter only the relay’s address, like party.example.com.' };
  }
  if (u.protocol === 'http:' && !isLocalHost(u.hostname)) {
    return { error: 'The relay needs an https:// address, so passwords don’t cross the Internet unprotected.' };
  }
  return { url: u.origin, agentUrl: `${u.protocol === 'https:' ? 'wss' : 'ws'}://${u.host}${P.AGENT_PATH}` };
}

function configProblem(config: RelayConfig): string | null {
  if (!config.key) return 'Enter the relay key: the RELAY_KEY the relay was started with.';
  if (P.normalizePassword(config.password).length < P.MIN_PASSWORD_LENGTH) {
    return `Choose a password for guests: at least ${P.MIN_PASSWORD_LENGTH} letters.`;
  }
  return null;
}

const LOCAL = new BlockList();
LOCAL.addSubnet('127.0.0.0', 8, 'ipv4');
LOCAL.addSubnet('10.0.0.0', 8, 'ipv4');
LOCAL.addSubnet('172.16.0.0', 12, 'ipv4');
LOCAL.addSubnet('192.168.0.0', 16, 'ipv4');
LOCAL.addSubnet('169.254.0.0', 16, 'ipv4');
LOCAL.addAddress('::1', 'ipv6');
LOCAL.addSubnet('fc00::', 7, 'ipv6');
LOCAL.addSubnet('fe80::', 10, 'ipv6');

function isLocalHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local')) return true;
  const family = isIP(host);
  return family !== 0 && LOCAL.check(host, family === 6 ? 'ipv6' : 'ipv4');
}

function describeError(err: Error, url: string): string {
  const status = /Unexpected server response: (\d+)/.exec(err.message)?.[1];
  if (status === '401') return 'The relay key is wrong: use the RELAY_KEY the relay was started with.';
  if (status === '404' || status === '426' || status === '200') return `There’s no AudioBadger relay at ${url}.`;
  if (status) return `The relay answered with an error (${status}).`;
  const code = (err as NodeJS.ErrnoException).code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `Can’t find ${url}. Check the address and the Internet connection.`;
  if (code === 'ECONNREFUSED') return `Nothing answers at ${url}.`;
  if (code === 'ECONNRESET' || code === 'EPIPE') return 'The connection to the relay broke off.';
  if (code === 'ETIMEDOUT' || /timed out/i.test(err.message)) return 'The relay didn’t answer in time.';
  if (code?.startsWith('ERR_TLS') || /certificate/i.test(err.message)) return 'The relay’s HTTPS certificate isn’t valid.';
  return err.message;
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}
