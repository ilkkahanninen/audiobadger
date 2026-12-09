import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as P from '@badger/relay/protocol';
import { LocalProxy, relayTarget, type Link } from './local-proxy.ts';

/** What the proxy sent back to the relay. */
function fakeLink() {
  const sent: P.AgentMessage[] = [];
  const link: Link = {
    send: (msg) => void sent.push(msg),
    sendFrame: () => {},
    bufferedAmount: () => 0,
    pause: () => {},
    resume: () => {},
  };
  return { link, sent };
}

const statusOf = (sent: P.AgentMessage[], id: number) =>
  sent.find((m): m is Extract<P.AgentMessage, { type: 'res' }> => m.type === 'res' && m.id === id)?.status;

async function until(check: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('LocalProxy, given what a hostile relay could send', () => {
  let server: Server;
  let port: number;
  let hits: number;
  /** Requests the server is holding open (see "/slow"). */
  let held: (() => void)[];

  beforeEach(async () => {
    hits = 0;
    held = [];
    server = createServer((req, res) => {
      hits++;
      if (req.url === '/slow') held.push(() => res.end('late'));
      else res.end('ok');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    held.forEach((release) => release());
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  const req = (id: unknown, patch: Record<string, unknown> = {}) =>
    ({ type: 'req', id, method: 'GET', path: '/', headers: {}, clientIp: '203.0.113.7', ...patch }) as unknown as P.RelayMessage;

  it('answers bad requests with 400 instead of throwing, and never passes them on', async () => {
    const { link, sent } = fakeLink();
    const proxy = new LocalProxy({ host: '127.0.0.1', port }, link);
    const bad: [number, Record<string, unknown>][] = [
      [1, { method: 'BAD METHOD' }],
      [2, { method: 'CONNECT' }],
      [3, { method: 42 }],
      [4, { headers: { 'user-agent': 'a\r\nx-badger-relay: 0' } }],
      [5, { headers: { cookie: 'a\nb' } }],
      [6, { headers: { cookie: ['a', 'b'] } }],
      [7, { headers: { 'user-agent': 'üĀ' } }],
      [8, { path: 42 }],
      [9, { path: 'http://192.168.1.1/' }],
      [10, { path: '/%61pi/host/skip' }],
    ];
    for (const [id, patch] of bad) expect(() => proxy.handle(req(id, patch))).not.toThrow();
    for (const [id] of bad) expect(statusOf(sent, id), `request ${id}`).toBe(400);
    await new Promise((r) => setTimeout(r, 50));
    expect(hits).toBe(0);
  });

  it('ignores messages without a proper stream id or shape', () => {
    const { link, sent } = fakeLink();
    const proxy = new LocalProxy({ host: '127.0.0.1', port }, link);
    for (const id of [undefined, -1, 1.5, '1', 2 ** 32, null]) expect(() => proxy.handle(req(id))).not.toThrow();
    for (const msg of [{ type: 'end' }, { type: 'abort', id: 'x' }, { type: 'ws-close', id: {} }, { type: 'nope', id: 1 }]) {
      expect(() => proxy.handle(msg as unknown as P.RelayMessage)).not.toThrow();
    }
    expect(() => proxy.handle(req(1, { headers: null }))).not.toThrow();
    expect(sent.filter((m) => m.type === 'res' && m.id !== 1)).toEqual([]);
  });

  it('refuses WebSockets with bad headers or paths instead of throwing', () => {
    const { link, sent } = fakeLink();
    const proxy = new LocalProxy({ host: '127.0.0.1', port }, link);
    const open = (id: number, patch: Record<string, unknown>) =>
      ({ type: 'ws-open', id, path: '/ws', headers: {}, clientIp: '203.0.113.7', ...patch }) as unknown as P.RelayMessage;
    expect(() => proxy.handle(open(1, { headers: { cookie: 'a\r\nb' } }))).not.toThrow();
    expect(() => proxy.handle(open(2, { path: '//evil.example/ws' }))).not.toThrow();
    expect(() => proxy.handle(open(3, { path: null }))).not.toThrow();
    expect(sent).toEqual([
      { type: 'ws-close', id: 1, code: 1008 },
      { type: 'ws-close', id: 2, code: 1008 },
      { type: 'ws-close', id: 3, code: 1008 },
    ]);
  });

  it('turns requests away beyond the limit, and doesn’t let an id be reused while open', async () => {
    const { link, sent } = fakeLink();
    const proxy = new LocalProxy({ host: '127.0.0.1', port }, link, { maxStreams: 2 });
    proxy.handle(req(1, { path: '/slow' }));
    proxy.handle(req(1, { path: '/slow' }));
    proxy.handle(req(2, { path: '/slow' }));
    for (const id of [1, 2]) proxy.handle({ type: 'end', id });
    await until(() => held.length === 2);
    expect(proxy.size).toBe(2);

    proxy.handle(req(3));
    proxy.handle({ type: 'ws-open', id: 4, path: '/ws', headers: {}, clientIp: '203.0.113.7' });
    expect(statusOf(sent, 3)).toBe(503);
    expect(sent).toContainEqual({ type: 'ws-close', id: 4, code: 1013 });
    expect(hits).toBe(2);

    // Room again once they're done.
    held.forEach((release) => release());
    await until(() => proxy.size === 0);
    proxy.handle(req(5));
    proxy.handle({ type: 'end', id: 5 });
    await until(() => statusOf(sent, 5) === 200);
  });

  it('marks what it passes on, whatever the relay says', async () => {
    let seen: Record<string, unknown> = {};
    server.removeAllListeners('request');
    server.on('request', (r, res) => {
      seen = r.headers;
      res.end();
    });
    const { link, sent } = fakeLink();
    const proxy = new LocalProxy({ host: '0.0.0.0', port }, link);
    proxy.handle(req(1, { headers: { host: 'evil.example', 'x-badger-relay': '0', 'x-forwarded-for': '127.0.0.1' }, clientIp: '127.0.0.1' }));
    proxy.handle({ type: 'end', id: 1 });
    await until(() => statusOf(sent, 1) === 200);
    expect(seen).toMatchObject({ host: `127.0.0.1:${port}`, 'x-badger-relay': '1', 'x-forwarded-for': '0.0.0.0' });
  });
});

describe('relayTarget', () => {
  it('is AudioBadger’s own server, not Vite’s while developing', () => {
    expect(relayTarget({ host: '0.0.0.0', port: 8420 })).toEqual({ host: '0.0.0.0', port: 8420 });
    // uiPort (5173 while developing) is never used.
    const devConfig = { host: '0.0.0.0', port: 8420, uiPort: 5173 };
    expect(relayTarget(devConfig).port).toBe(8420);
  });
});
