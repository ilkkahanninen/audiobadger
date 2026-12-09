import { createHash, randomBytes } from 'node:crypto';
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { createRelay, joinKey, type Relay } from '@badger/relay';
import { RelayClient, relayAddress, type RelayConfig } from './relay-client.ts';

const KEY = 'test-relay-key-0123456789';
const silent = { info() {}, warn() {} };
/** Guests' address, as the hosting platform's proxy would report it. */
const GUEST_IP = '203.0.113.7';

/** Stands in for AudioBadger's web server: the relay's requests end up here. */
async function startLocal() {
  const hits = new Map<string, number>();
  const server = createServer((req, res) => {
    const path = req.url ?? '';
    hits.set(path, (hits.get(path) ?? 0) + 1);
    if (path === '/' || path === '/assets/app.js') {
      const body = path === '/' ? '<!doctype html><title>app</title>' : 'console.log("app")';
      res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'public, max-age=0', etag: '"v1"' });
      return void res.end(body);
    }
    if (path === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return void res.end(JSON.stringify({ headers: req.headers }));
    }
    if (path === '/api/uploads' || path === '/api/queue') {
      const hash = createHash('sha256');
      let bytes = 0;
      req.on('data', (chunk: Buffer) => {
        hash.update(chunk);
        bytes += chunk.byteLength;
      });
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ sha256: hash.digest('hex'), bytes }));
      });
      return;
    }
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ server });
  const sockets = new Set<WebSocket>();
  wss.on('connection', (ws, req) => {
    sockets.add(ws);
    ws.on('close', () => sockets.delete(ws));
    ws.send(JSON.stringify({ type: 'hello', relayed: req.headers['x-badger-relay'] ?? null }));
    ws.on('message', (data) => {
      const text = data.toString();
      if (text === 'kick') ws.close(4000, 'kicked');
      else ws.send(`echo:${text}`);
    });
  });
  await listen(server);
  return { server, wss, hits, sockets, port: (server.address() as AddressInfo).port };
}

function listen(server: Server): Promise<void> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
}

interface Res {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

/** A guest's request, as the relay gets it from the hosting platform's proxy. */
function http(port: number, path: string, opts: { method?: string; headers?: Record<string, string>; body?: Buffer | string } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: { 'x-forwarded-for': GUEST_IP, ...opts.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

/** Opens a guest WebSocket; resolves with its first message, or how it closed or failed. */
function guestSocket(port: number, path: string, cookie?: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { 'x-forwarded-for': GUEST_IP, ...(cookie ? { cookie } : {}) } });
  const messages: string[] = [];
  ws.on('message', (data) => messages.push(data.toString()));
  const closed = new Promise<{ code: number; reason: string }>((resolve) => ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() })));
  const error = new Promise<string>((resolve) => ws.on('error', (err) => resolve(err.message)));
  const opened = new Promise<void>((resolve) => ws.on('open', () => resolve()));
  return { ws, messages, closed, error, opened };
}

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const documentLoad = { accept: 'text/html', 'sec-fetch-dest': 'document' };

describe('the relay', () => {
  let relay: Relay;
  let relayPort: number;
  let local: Awaited<ReturnType<typeof startLocal>>;
  const clients: RelayClient[] = [];

  function config(patch: Partial<RelayConfig> = {}): RelayConfig {
    return {
      enabled: true,
      host: `http://127.0.0.1:${relayPort}`,
      key: KEY,
      password: 'ABCD',
      partyName: 'Sauna <party>',
      maxUploadBytes: 30_000_000,
      ...patch,
    };
  }

  async function connect(patch: Partial<RelayConfig> = {}): Promise<RelayClient> {
    const client = new RelayClient({ host: '0.0.0.0', port: local.port }, silent, { retryMs: 20, maxRetryMs: 100, refusedRetryMs: 100 });
    clients.push(client);
    client.apply(config(patch));
    await until(() => client.status().state === 'connected');
    return client;
  }

  async function login(): Promise<string> {
    const res = await http(relayPort, '/_relay/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: ' abcd ' }),
    });
    expect(res.status).toBe(200);
    return String(res.headers['set-cookie']).split(';')[0]!;
  }

  beforeEach(async () => {
    local = await startLocal();
    relay = createRelay({ key: KEY, trustProxyHops: 1, cacheBytes: 1024 * 1024 });
    await listen(relay.server);
    relayPort = (relay.server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    for (const c of clients.splice(0)) c.close();
    await relay.close();
    for (const ws of local.sockets) ws.terminate();
    local.wss.close();
    await new Promise((r) => local.server.close(r));
  });

  it('says the party is off while AudioBadger isn’t connected', async () => {
    const page = await http(relayPort, '/', { headers: documentLoad });
    expect(page.status).toBe(503);
    expect(page.body).toContain('The party isn’t on right now');
    expect((await http(relayPort, '/api/state')).status).toBe(503);
    expect((await guestSocket(relayPort, '/ws').closed).code).toBe(4503);
    expect((await http(relayPort, '/_relay/health')).status).toBe(200);
  });

  it('refuses an AudioBadger with the wrong key', async () => {
    const client = new RelayClient({ host: '127.0.0.1', port: local.port }, silent, { retryMs: 20 });
    clients.push(client);
    client.apply(config({ key: 'wrong-key-wrong-key' }));
    await until(() => client.status().state === 'error');
    expect(client.status().error).toMatch(/relay key is wrong/);
  });

  it('asks for the password before passing anything on', async () => {
    await connect();
    const page = await http(relayPort, '/', { headers: documentLoad });
    expect(page.status).toBe(200);
    expect(page.body).toContain('Sauna &#60;party&#62;');
    expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    expect(page.headers['cache-control']).toBe('no-store');

    const api = await http(relayPort, '/api/state');
    expect(api.status).toBe(401);
    expect(JSON.parse(api.body)).toMatchObject({ relayLogin: true });
    expect((await guestSocket(relayPort, '/ws').closed).code).toBe(4401);
    expect(local.hits.size).toBe(0);
  });

  it('logs in with the password or the QR code’s key, but only from its own page', async () => {
    await connect();
    const post = (body: unknown, headers: Record<string, string> = {}) =>
      http(relayPort, '/_relay/login', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

    expect((await post({ password: 'wxyz' })).status).toBe(401);
    expect((await post({ password: 'abcd' }, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await post({ password: 'abcd' }, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })).status).toBe(403);

    const ok = await post({ password: 'ABCD' });
    expect(ok.status).toBe(200);
    expect(String(ok.headers['set-cookie'])).toMatch(/^ba_relay=[\w-]+; Path=\/; HttpOnly; SameSite=Lax/);
    expect((await post({ key: joinKey(KEY, 'abcd') })).status).toBe(200);
  });

  it('makes a guesser wait', async () => {
    await connect();
    const guess = () =>
      http(relayPort, '/_relay/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"password":"nope"}' });
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await guess()).status);
    expect(statuses).toEqual([401, 401, 401, 401, 429, 429]);
  });

  it('passes guests’ requests on, marked as relayed and without the relay’s cookie', async () => {
    await connect();
    const cookie = await login();
    const res = await http(relayPort, '/api/state', { headers: { cookie: `${cookie}; ba_device=abc`, 'if-none-match': '"x"', range: 'bytes=0-1' } });
    expect(res.status).toBe(200);
    const { headers } = JSON.parse(res.body) as { headers: Record<string, string> };
    expect(headers['x-badger-relay']).toBe('1');
    expect(headers['x-forwarded-for']).toBe(GUEST_IP);
    expect(headers.host).toBe(`127.0.0.1:${local.port}`);
    expect(headers.cookie).toBe('ba_device=abc');
    expect(headers['if-none-match']).toBeUndefined();
    expect(headers.range).toBeUndefined();
  });

  it('keeps the app’s files, so the laptop sends each once', async () => {
    await connect();
    const cookie = await login();
    for (let i = 0; i < 3; i++) {
      const res = await http(relayPort, '/assets/app.js', { headers: { cookie } });
      expect(res.body).toBe('console.log("app")');
    }
    expect(local.hits.get('/assets/app.js')).toBe(1);
    const again = await http(relayPort, '/assets/app.js', { headers: { cookie, 'if-none-match': '"v1"' } });
    expect(again.status).toBe(304);
    // Answers that mustn't be kept aren't.
    await http(relayPort, '/api/state', { headers: { cookie } });
    await http(relayPort, '/api/state', { headers: { cookie } });
    expect(local.hits.get('/api/state')).toBe(2);
  });

  it('refuses host controls, the party screen, and paths written to slip past', async () => {
    await connect();
    const cookie = await login();
    for (const path of ['/api/host/settings', '/api/display/wifi-qr.svg', '/ws/host']) {
      expect((await http(relayPort, path, { headers: { cookie } })).status, path).toBe(404);
    }
    for (const path of ['/%61pi/host/settings', '/api/../api/host/settings', '//api/host/settings', '/api\\host']) {
      expect((await http(relayPort, path, { headers: { cookie } })).status, path).toBe(400);
    }
    expect(await guestSocket(relayPort, '/ws/display', cookie).error).toMatch(/404/);
    expect([...local.hits.keys()]).toEqual([]);
  });

  it('streams a large upload to the laptop intact', async () => {
    await connect();
    const cookie = await login();
    const file = randomBytes(20 * 1024 * 1024);
    const res = await http(relayPort, '/api/uploads', { method: 'POST', headers: { cookie, 'content-type': 'application/octet-stream' }, body: file });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ sha256: createHash('sha256').update(file).digest('hex'), bytes: file.byteLength });
  }, 20_000);

  it('refuses bodies over the limit', async () => {
    await connect();
    const cookie = await login();
    const res = await http(relayPort, '/api/queue', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: Buffer.alloc(2_000_000) });
    expect(res.status).toBe(413);
    // Also when the size isn't said beforehand.
    const chunked = await http(relayPort, '/api/queue', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      body: Buffer.alloc(2_000_000),
    });
    expect(chunked.status).toBe(413);
  });

  it('carries WebSocket messages both ways, and the laptop’s close code', async () => {
    await connect();
    const cookie = await login();
    const guest = guestSocket(relayPort, '/ws', cookie);
    await guest.opened;
    await until(() => guest.messages.length === 1);
    expect(JSON.parse(guest.messages[0]!)).toEqual({ type: 'hello', relayed: '1' });
    guest.ws.send('hi');
    await until(() => guest.messages.length === 2);
    expect(guest.messages[1]).toBe('echo:hi');
    guest.ws.send('kick');
    expect(await guest.closed).toEqual({ code: 4000, reason: 'kicked' });
  });

  it('a new password logs guests out', async () => {
    const client = await connect();
    const cookie = await login();
    const guest = guestSocket(relayPort, '/ws', cookie);
    await guest.opened;
    client.apply(config({ password: 'WXYZ' }));
    expect((await guest.closed).code).toBe(4401);
    expect((await http(relayPort, '/api/state', { headers: { cookie } })).status).toBe(401);
    expect(client.join()?.password).toBe('WXYZ');
  });

  it('another AudioBadger with the key takes over, and the cache starts over', async () => {
    const first = await connect();
    const cookie = await login();
    await http(relayPort, '/assets/app.js', { headers: { cookie } });
    await connect({ partyName: 'Second' });
    await until(() => first.status().state === 'error');
    expect(first.status().error).toMatch(/Another AudioBadger took over/);
    await http(relayPort, '/assets/app.js', { headers: { cookie } });
    expect(local.hits.get('/assets/app.js')).toBe(2);
    // It doesn't take the relay back by itself.
    await new Promise((r) => setTimeout(r, 300));
    expect(first.status().state).toBe('error');
  });

  it('tells guests when AudioBadger goes away', async () => {
    const client = await connect();
    const cookie = await login();
    const guest = guestSocket(relayPort, '/ws', cookie);
    await guest.opened;
    client.close();
    expect((await guest.closed).code).toBe(4503);
    expect((await http(relayPort, '/api/state', { headers: { cookie } })).status).toBe(503);
    expect((await http(relayPort, '/', { headers: { ...documentLoad, cookie } })).status).toBe(503);
  });

  it('gives the join address with a key for the QR code', async () => {
    const client = await connect();
    expect(client.join()).toEqual({
      url: `http://127.0.0.1:${relayPort}`,
      host: `http://127.0.0.1:${relayPort}`,
      password: 'ABCD',
      joinUrl: `http://127.0.0.1:${relayPort}/#key=${joinKey(KEY, 'abcd')}`,
    });
  });
});

describe('relayAddress', () => {
  it('uses https unless the relay is on this machine or network', () => {
    expect(relayAddress('party.example.com')).toEqual({ url: 'https://party.example.com', agentUrl: 'wss://party.example.com/_relay/agent' });
    expect(relayAddress(' https://party.example.com:8443/ ')).toEqual({
      url: 'https://party.example.com:8443',
      agentUrl: 'wss://party.example.com:8443/_relay/agent',
    });
    expect(relayAddress('http://192.168.1.5:8787')).toEqual({ url: 'http://192.168.1.5:8787', agentUrl: 'ws://192.168.1.5:8787/_relay/agent' });
    expect(relayAddress('http://localhost:8787')).toMatchObject({ url: 'http://localhost:8787' });
    expect(relayAddress('http://party.example.com')).toHaveProperty('error');
    expect(relayAddress('https://party.example.com/path')).toHaveProperty('error');
    expect(relayAddress('')).toHaveProperty('error');
  });
});

describe('a hostile relay', () => {
  it('can’t take AudioBadger down with what it sends', async () => {
    const local = await startLocal();
    const fake = createServer();
    const wss = new WebSocketServer({ server: fake });
    const fromLaptop: unknown[] = [];
    let relaySocket: WebSocket | null = null;
    wss.on('connection', (ws) => {
      relaySocket = ws;
      ws.on('message', (data, binary) => {
        if (!binary) fromLaptop.push(JSON.parse(data.toString()));
      });
    });
    await listen(fake);
    const client = new RelayClient({ host: '127.0.0.1', port: local.port }, silent, { retryMs: 20 });
    try {
      client.apply({
        enabled: true,
        host: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`,
        key: KEY,
        password: 'abcd',
        partyName: 'Party',
        maxUploadBytes: 1_000_000,
      });
      await until(() => fromLaptop.length === 1);
      const send = (msg: unknown) => relaySocket!.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
      send({ type: 'welcome' });
      await until(() => client.status().state === 'connected');

      for (const msg of [
        'null',
        '42',
        '[]',
        '{"type":"req"}',
        { type: 'req', id: 1, method: 'BAD METHOD', path: '/', headers: {}, clientIp: '1.2.3.4' },
        { type: 'req', id: 2, method: 'GET', path: '/', headers: { 'user-agent': 'a\r\nb' }, clientIp: '1.2.3.4' },
        { type: 'ws-open', id: 3, path: '/ws', headers: { cookie: 'a\r\nb' }, clientIp: '1.2.3.4' },
        { type: 'stats', failedLogins: 'many', lockedUntil: 'soon' },
      ]) {
        send(msg);
      }
      relaySocket!.send(Buffer.from([9, 9]), { binary: true });
      // It still answers a proper request afterwards.
      send({ type: 'req', id: 4, method: 'GET', path: '/api/state', headers: {}, clientIp: '1.2.3.4' });
      send({ type: 'end', id: 4 });
      await until(() => fromLaptop.some((m) => (m as { type: string; id: number }).type === 'end' && (m as { id: number }).id === 4));

      const answers = fromLaptop.filter((m): m is { type: 'res'; id: number; status: number } => (m as { type: string }).type === 'res');
      expect(answers.map((m) => [m.id, m.status])).toEqual([
        [1, 400],
        [2, 400],
        [4, 200],
      ]);
      expect(fromLaptop).toContainEqual({ type: 'ws-close', id: 3, code: 1008 });
      expect(client.status()).toMatchObject({ state: 'connected', failedLogins: 0, lockedUntil: null });
    } finally {
      client.close();
      wss.close();
      fake.closeAllConnections();
      await new Promise((r) => fake.close(r));
      local.wss.close();
      await new Promise((r) => local.server.close(r));
    }
  });
});
