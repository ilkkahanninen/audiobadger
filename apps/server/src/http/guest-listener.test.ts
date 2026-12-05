import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { GuestListener } from './guest-listener.ts';

const silent = { info: () => {}, warn: () => {} };
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

/** A stand-in for the Fastify server: answers with the caller's address, and echoes websockets. */
async function mainServer(): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => res.end(`hello ${req.socket.remoteAddress}`));
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) =>
    wss.handleUpgrade(req, socket, head, (ws) => ws.on('message', (m) => ws.send(`echo ${m}`))),
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(() => resolve()));
  });
  return { server, port: (server.address() as AddressInfo).port };
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  const { port } = s.address() as AddressInfo;
  await new Promise((resolve) => s.close(resolve));
  return port;
}

function listener(main: Server, mainPort: number, override: number | null = null): GuestListener {
  const l = new GuestListener(main, { mainPort, host: '127.0.0.1', override, retryMs: 50 }, silent);
  cleanup.push(() => l.close());
  return l;
}

async function get(port: number): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}/`);
  return res.text();
}

describe('GuestListener', () => {
  it('serves the main server on the guest port, with the caller’s own address', async () => {
    const { server, port: mainPort } = await mainServer();
    const l = listener(server, mainPort);
    const port = await freePort();
    await l.apply(port);
    expect(l.status()).toEqual({ port, error: null, override: false });
    expect(await get(port)).toBe('hello 127.0.0.1');
  });

  it('passes websockets through', async () => {
    const { server, port: mainPort } = await mainServer();
    const l = listener(server, mainPort);
    const port = await freePort();
    await l.apply(port);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    cleanup.push(() => ws.close());
    await new Promise((resolve) => ws.once('open', resolve));
    ws.send('hi');
    const reply = await new Promise((resolve) => ws.once('message', (m) => resolve(String(m))));
    expect(reply).toBe('echo hi');
  });

  it('falls back to the main port when the guest port is taken, and retries', async () => {
    const { server, port: mainPort } = await mainServer();
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const taken = (blocker.address() as AddressInfo).port;
    const l = listener(server, mainPort);
    await l.apply(taken);
    expect(l.status()).toEqual({
      port: mainPort,
      error: `Port ${taken} is used by another app, so guests use port ${mainPort} for now.`,
      override: false,
    });
    // Once the other app lets go of the port, the retry picks it up.
    const changed = new Promise<void>((resolve) => l.once('changed', () => resolve()));
    await new Promise((resolve) => blocker.close(resolve));
    await changed;
    expect(l.status()).toEqual({ port: taken, error: null, override: false });
  });

  it('closes the old port when the port changes, cutting its connections', async () => {
    const { server, port: mainPort } = await mainServer();
    const l = listener(server, mainPort);
    const first = await freePort();
    await l.apply(first);
    const ws = new WebSocket(`ws://127.0.0.1:${first}/ws`);
    await new Promise((resolve) => ws.once('open', resolve));
    const closed = new Promise((resolve) => ws.once('close', resolve));
    const second = await freePort();
    await l.apply(second);
    await closed;
    await expect(get(first)).rejects.toThrow();
    expect(await get(second)).toBe('hello 127.0.0.1');
  });

  it('opens nothing when the guest port is the main port', async () => {
    const { server, port: mainPort } = await mainServer();
    const l = listener(server, mainPort);
    await l.apply(mainPort);
    expect(l.status()).toEqual({ port: mainPort, error: null, override: false });
  });

  it('ignores Settings when the port is overridden', async () => {
    const { server, port: mainPort } = await mainServer();
    const l = listener(server, mainPort, 5173);
    const port = await freePort();
    await l.apply(port);
    expect(l.status()).toEqual({ port: 5173, error: null, override: true });
    await expect(get(port)).rejects.toThrow();
  });
});
