import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { User } from '../db/store.ts';
import { COOKIE, registerRoutes, relayedAllowed, type RouteDeps } from './routes.ts';

const bob = { id: 2, nickname: 'Bob', role: 'guest', bannedAt: null } as unknown as User;

/** The routes with a stand-in party: "banned-token" is a banned guest's cookie, "bob-token" Bob's. */
async function app() {
  const skip = vi.fn(async () => {});
  const join = vi.fn(() => ({ user: bob, token: 'new-token' }));
  const added = { item: { id: 1, title: 'Song' }, duplicate: false, voted: false };
  const queue = { submitLink: vi.fn(async () => added), addAgain: vi.fn(async () => added) };
  const party = {
    authenticate: (token?: string) => (token === 'bob-token' ? bob : null),
    isBanned: (token?: string) => token === 'banned-token',
    join,
    touch: () => {},
    buildBase: () => ({}),
    forUser: (_base: unknown, user: User | null, overInternet?: boolean) => ({ me: user, overInternet }),
    playback: { skip },
    queue,
  };
  const server = Fastify();
  await server.register(cookie);
  registerRoutes(server, { party, config: { uiPort: 8420 } } as unknown as RouteDeps);
  await server.ready();
  return { server, skip, join, queue };
}

describe('joining', () => {
  it('lets a new guest join', async () => {
    const { server, join } = await app();
    const res = await server.inject({ method: 'POST', url: '/api/join', payload: { nickname: 'Bob' } });
    expect(res.statusCode).toBe(200);
    expect(join).toHaveBeenCalledWith('Bob');
  });

  it('doesn’t let a banned guest back in under a new name', async () => {
    const { server, join } = await app();
    const res = await server.inject({
      method: 'POST',
      url: '/api/join',
      payload: { nickname: 'Bob2' },
      cookies: { [COOKIE]: 'banned-token' },
    });
    expect(res.statusCode).toBe(403);
    expect(join).not.toHaveBeenCalled();
  });
});

describe('host controls', () => {
  const skip = (headers: Record<string, string>) => async () => {
    const { server, skip } = await app();
    const res = await server.inject({ method: 'POST', url: '/api/host/skip', headers });
    return { status: res.statusCode, skipped: skip.mock.calls.length > 0 };
  };

  it('work from the app’s own page on the laptop', async () => {
    expect(await skip({ host: '127.0.0.1:8420', origin: 'http://127.0.0.1:8420' })()).toEqual({ status: 200, skipped: true });
    expect(await skip({ host: 'localhost:5173', origin: 'http://localhost:5173' })()).toEqual({ status: 200, skipped: true });
    expect(await skip({ host: '127.0.0.1:8420' })()).toEqual({ status: 200, skipped: true });
  });

  it('refuse other websites open on the laptop', async () => {
    expect(await skip({ host: '127.0.0.1:8420', origin: 'https://evil.example' })()).toEqual({ status: 403, skipped: false });
    expect(await skip({ host: '127.0.0.1:8420', origin: 'null' })()).toEqual({ status: 403, skipped: false });
    expect(await skip({ host: '127.0.0.1:8420', 'sec-fetch-site': 'cross-site' })()).toEqual({ status: 403, skipped: false });
  });

  it('refuse a website whose name points at the laptop', async () => {
    expect(await skip({ host: 'evil.example:8420' })()).toEqual({ status: 403, skipped: false });
  });
});

describe('guests over the Internet', () => {
  const relayed = { 'x-badger-relay': '1', 'x-forwarded-for': '203.0.113.7', host: '127.0.0.1:8420' };

  it('never count as the laptop, even though the relay’s requests come from it', async () => {
    const { server, skip } = await app();
    const res = await server.inject({ method: 'POST', url: '/api/host/skip', headers: { ...relayed, origin: 'http://127.0.0.1:8420' } });
    expect(res.statusCode).toBe(404);
    expect(skip).not.toHaveBeenCalled();
  });

  it('reach the guest API', async () => {
    const { server, join } = await app();
    expect((await server.inject({ url: '/api/state', headers: relayed })).statusCode).toBe(200);
    expect((await server.inject({ method: 'HEAD', url: '/api/state', headers: relayed })).statusCode).toBe(200);
    const res = await server.inject({ method: 'POST', url: '/api/join', headers: relayed, payload: { nickname: 'Bob' } });
    expect(res.statusCode).toBe(200);
    expect(join).toHaveBeenCalledWith('Bob');
  });

  it('don’t reach the party screen’s routes, however the path is written', async () => {
    const { server } = await app();
    for (const url of ['/api/display/wifi-qr.svg', '/%61pi/display/wifi-qr.svg', '/api/display/%77ifi-qr.svg', '/api/host/qr?url=http://x']) {
      const res = await server.inject({ url, headers: relayed });
      expect(res.statusCode, url).toBe(404);
    }
  });

  it('are told so, and so are the songs they add', async () => {
    const { server, queue } = await app();
    expect((await server.inject({ url: '/api/state', headers: relayed })).json()).toMatchObject({ overInternet: true });
    expect((await server.inject({ url: '/api/state' })).json()).toMatchObject({ overInternet: false });

    const cookie = { cookie: `${COOKIE}=bob-token` };
    const link = 'https://www.mixcloud.com/someone/mix/';
    await server.inject({ method: 'POST', url: '/api/queue', headers: { ...relayed, ...cookie }, payload: { link } });
    expect(queue.submitLink).toHaveBeenLastCalledWith(bob, link, { overInternet: true });
    await server.inject({ method: 'POST', url: '/api/queue', headers: cookie, payload: { link } });
    expect(queue.submitLink).toHaveBeenLastCalledWith(bob, link, { overInternet: false });
    await server.inject({ method: 'POST', url: '/api/history/5/add', headers: { ...relayed, ...cookie } });
    expect(queue.addAgain).toHaveBeenLastCalledWith(bob, 5, { overInternet: true });
  });

  it('decide by the route the router matched', () => {
    expect(relayedAllowed('GET', undefined)).toBe(true);
    expect(relayedAllowed('POST', undefined)).toBe(false);
    expect(relayedAllowed('GET', '/assets/index-abc.js')).toBe(true);
    expect(relayedAllowed('GET', '/')).toBe(true);
    expect(relayedAllowed('GET', '/ws')).toBe(true);
    expect(relayedAllowed('GET', '/ws/host')).toBe(false);
    expect(relayedAllowed('GET', '/ws/display')).toBe(false);
    expect(relayedAllowed('GET', '/api/host/qr')).toBe(false);
    expect(relayedAllowed('PATCH', '/api/host/settings')).toBe(false);
    expect(relayedAllowed('POST', '/api/queue/:id/vote')).toBe(true);
    expect(relayedAllowed('POST', '/assets/index-abc.js')).toBe(false);
  });
});
