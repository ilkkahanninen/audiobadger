import { EventEmitter } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { Socket } from 'node:net';
import type { GuestPortStatus } from '@badger/shared';

const RETRY_MS = 30_000;

interface Log {
  info(msg: string): void;
  warn(msg: string): void;
}

export interface GuestListenerOptions {
  /** The main server's port, which guests use when the guest port can't be opened. */
  mainPort: number;
  host: string;
  /** Set in development: guests use this port and nothing is opened. */
  override: number | null;
  retryMs?: number;
}

/**
 * Serves the app on the guest port from Settings (80 by default, so guests' address has no port
 * number), next to the main port. Requests are handed to the main server with their own sockets, so
 * the laptop-only checks still see each guest's real address.
 *
 * If the port can't be opened, guests use the main port, the host page shows why, and it's tried
 * again every 30 seconds.
 */
export class GuestListener extends EventEmitter<{ changed: [] }> {
  private server: Server | null = null;
  private readonly sockets = new Set<Socket>();
  private wanted: number | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private work: Promise<void> = Promise.resolve();
  private current: GuestPortStatus;

  constructor(
    private readonly main: Server,
    private readonly opts: GuestListenerOptions,
    private readonly log: Log,
  ) {
    super();
    this.current = { port: opts.override ?? opts.mainPort, error: null, override: opts.override !== null };
  }

  status(): GuestPortStatus {
    return this.current;
  }

  /** Serve guests on `port`. Calls run one at a time; repeating the current port does nothing. */
  apply(port: number): Promise<void> {
    this.work = this.work.then(() => this.switchTo(port));
    return this.work;
  }

  close(): Promise<void> {
    this.clearRetry();
    this.wanted = null;
    this.work = this.work.then(() => this.stop());
    return this.work;
  }

  private async switchTo(port: number): Promise<void> {
    if (this.opts.override !== null) return;
    if (port === this.wanted && this.current.error === null) return;
    const retrying = port === this.wanted;
    this.wanted = port;
    this.clearRetry();
    await this.stop();
    if (port === this.opts.mainPort) return this.set({ port, error: null });
    try {
      this.server = await this.listen(port);
      this.log.info(`Guests use port ${port}`);
      this.set({ port, error: null });
    } catch (err) {
      const error = `${describe(err, port)}, so guests use port ${this.opts.mainPort} for now.`;
      if (!retrying || error !== this.current.error) this.log.warn(error);
      this.set({ port: this.opts.mainPort, error });
      this.retryTimer = setTimeout(() => void this.apply(port), this.opts.retryMs ?? RETRY_MS);
      this.retryTimer.unref();
    }
  }

  private listen(port: number): Promise<Server> {
    const server = createServer();
    server.on('request', (req, res) => this.main.emit('request', req, res));
    server.on('upgrade', (req, socket, head) => this.main.emit('upgrade', req, socket, head));
    server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
    });
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, this.opts.host, () => {
        server.off('error', reject);
        server.on('error', (err) => this.log.warn(`Guest port ${port}: ${err.message}`));
        resolve(server);
      });
    });
  }

  /** Closes the guest port, including open pages' connections, so they notice and reconnect. */
  private async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = null;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private set(next: { port: number; error: string | null }): void {
    if (next.port === this.current.port && next.error === this.current.error) return;
    this.current = { ...next, override: false };
    this.emit('changed');
  }

  private clearRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }
}

function describe(err: unknown, port: number): string {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === 'EADDRINUSE') return `Port ${port} is used by another app`;
  if (code === 'EACCES') {
    if (port >= 1024) return `Port ${port} isn't allowed`;
    // macOS lets normal users open ports below 1024, but only on all addresses.
    return process.platform === 'darwin'
      ? `Port ${port} only works when HOST is 0.0.0.0 (all addresses)`
      : `Port ${port} needs administrator rights`;
  }
  return `Port ${port} couldn't be opened (${(err as Error).message})`;
}
