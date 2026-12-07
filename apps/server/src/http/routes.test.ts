import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { User } from '../db/store.ts';
import { COOKIE, registerRoutes, type RouteDeps } from './routes.ts';

const bob = { id: 2, nickname: 'Bob', role: 'guest', bannedAt: null } as unknown as User;

/** The routes with a stand-in party: "banned-token" is a banned guest's cookie, "bob-token" Bob's. */
async function app() {
  const skip = vi.fn(async () => {});
  const join = vi.fn(() => ({ user: bob, token: 'new-token' }));
  const party = {
    authenticate: (token?: string) => (token === 'bob-token' ? bob : null),
    isBanned: (token?: string) => token === 'banned-token',
    join,
    touch: () => {},
    buildBase: () => ({}),
    forUser: (_base: unknown, user: User | null) => ({ me: user }),
    playback: { skip },
  };
  const server = Fastify();
  await server.register(cookie);
  registerRoutes(server, { party, config: { uiPort: 8420 } } as unknown as RouteDeps);
  await server.ready();
  return { server, skip, join };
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
