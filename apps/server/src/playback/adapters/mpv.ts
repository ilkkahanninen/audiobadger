import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { rm } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import type { SourceHealth } from '@badger/shared';
import type { QueueItem } from '../../db/store.ts';
import { run } from '../../media/proc.ts';
import { AdapterUnavailableError, type AdapterEvents, type PlayerAdapter } from './types.ts';

interface Pending {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
}

/** Plays local files with mpv, controlled over its JSON IPC socket. */
export class MpvAdapter extends EventEmitter<AdapterEvents> implements PlayerAdapter {
  readonly kind = 'file' as const;
  private proc: ChildProcess | null = null;
  private socket: Socket | null = null;
  private starting: Promise<void> | null = null;
  private requestId = 0;
  private readonly pending = new Map<number, Pending>();
  private buffer = '';
  /** mpv playlist entry id → queue item id */
  private readonly entries = new Map<number, number>();
  private currentItemId: number | null = null;
  private position = 0;
  private duration: number | null = null;
  private paused = false;
  private lastProgressEmit = 0;
  /** The song play() is starting, until stop(): a stop while it waits calls the start off. */
  private wanted: number | null = null;
  private readonly socketPath: string;

  /**
   * `gainOf` gives each song's gain to the party's loudness, in dB (LoudnessGains): files play at
   * full volume, turned up or down by it, as loud as songs in the Spotify and TIDAL apps.
   */
  constructor(
    runtimeDir: string,
    private readonly extraArgs: string[] = [],
    private readonly gainOf: (item: QueueItem) => Promise<number> = async () => 0,
  ) {
    super();
    this.socketPath = join(runtimeDir, 'mpv.sock');
  }

  async health(): Promise<SourceHealth> {
    try {
      const { stdout } = await run('mpv', ['--version'], { timeoutMs: 10_000 });
      const version = stdout.split('\n')[0]?.split(' ')[1];
      return { id: 'file', label: 'Files (mpv)', ok: true, detail: 'Ready', version, incognito: 'unsupported' };
    } catch {
      return {
        id: 'file',
        label: 'Files (mpv)',
        ok: false,
        detail: 'mpv not found. Install it with: brew install mpv',
        incognito: 'unsupported',
      };
    }
  }

  async play(item: QueueItem): Promise<void> {
    if (!item.filePath) throw new AdapterUnavailableError('Item has no file.');
    this.wanted = item.id;
    await this.ensureRunning();
    // Measured when the song was added. One from before that is measured now, which takes a
    // while for a long one.
    const slow = setTimeout(() => this.emit('status', { itemId: item.id, message: 'Evening out its loudness…' }), 1000);
    let gain: number;
    try {
      gain = await this.gainOf(item);
    } finally {
      clearTimeout(slow);
    }
    if (this.wanted !== item.id) throw new Error('Playback was stopped');
    await this.command(['set_property', 'volume-gain', gain]);
    this.currentItemId = item.id;
    this.position = 0;
    this.duration = item.durationMs ? item.durationMs / 1000 : null;
    this.paused = false;

    // Listening starts before loading, so the file can't load before anyone hears of it.
    let stopWaiting = () => {};
    const loaded = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('mpv did not start playback in time'));
      }, 15_000);
      const onEvent = (ev: Record<string, unknown>) => {
        if (ev.event === 'file-loaded') {
          cleanup();
          resolve();
        } else if (ev.event === 'end-file' && ev.reason === 'error') {
          cleanup();
          reject(new Error(`mpv could not play the file: ${String(ev.file_error ?? 'unknown error')}`));
        }
      };
      const cleanup = () => {
        clearTimeout(timer);
        this.events.off('event', onEvent);
      };
      stopWaiting = cleanup;
      this.events.on('event', onEvent);
    });
    // It may fail while a command below is still waiting; it's handled at `await loaded`.
    loaded.catch(() => {});

    try {
      await this.command(['set_property', 'pause', false]);
      const res = (await this.command(['loadfile', item.filePath, 'replace'])) as { playlist_entry_id?: number } | null;
      if (res?.playlist_entry_id !== undefined) this.entries.set(res.playlist_entry_id, item.id);
    } catch (err) {
      stopWaiting();
      throw err;
    }
    await loaded;
  }

  async pause(): Promise<void> {
    this.paused = true;
    await this.command(['set_property', 'pause', true]).catch(() => {});
  }

  async resume(): Promise<void> {
    this.paused = false;
    await this.command(['set_property', 'pause', false]).catch(() => {});
  }

  async stop(): Promise<void> {
    this.wanted = null;
    this.currentItemId = null;
    this.entries.clear();
    if (this.socket) await this.command(['stop']).catch(() => {});
  }

  async dispose(): Promise<void> {
    this.wanted = null;
    this.currentItemId = null;
    if (this.socket) await this.command(['quit']).catch(() => {});
    this.socket?.destroy();
    this.proc?.kill();
    this.proc = null;
    this.socket = null;
  }

  // ---------- internals ----------

  /** Internal raw mpv event bus. */
  private readonly events = new EventEmitter<{ event: [Record<string, unknown>] }>();

  private async ensureRunning(): Promise<void> {
    if (this.socket && this.proc && this.proc.exitCode === null) return;
    this.starting ??= this.start().finally(() => (this.starting = null));
    return this.starting;
  }

  private async start(): Promise<void> {
    await rm(this.socketPath, { force: true });
    const args = [
      '--idle=yes',
      '--no-video',
      '--no-config',
      '--no-terminal',
      '--audio-display=no',
      '--keep-open=no',
      // Full volume, as the Spotify and TIDAL apps play: the Mac's or the sound system's volume sets the level.
      '--volume=100',
      `--input-ipc-server=${this.socketPath}`,
    ];
    args.push(...this.extraArgs);
    const proc = spawn('mpv', args, { stdio: 'ignore' });
    this.proc = proc;
    proc.on('error', () => {});
    proc.on('exit', () => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.socket?.destroy();
      this.socket = null;
      const itemId = this.currentItemId;
      this.currentItemId = null;
      if (itemId !== null) this.emit('error', { itemId, error: new Error('mpv exited unexpectedly') });
    });

    // Wait for the IPC socket to appear.
    const deadline = Date.now() + 10_000;
    for (;;) {
      try {
        this.socket = await new Promise<Socket>((resolve, reject) => {
          const s = connect(this.socketPath);
          s.once('connect', () => resolve(s));
          s.once('error', reject);
        });
        break;
      } catch {
        if (Date.now() > deadline || proc.exitCode !== null) {
          proc.kill();
          throw new AdapterUnavailableError('Could not start mpv. Is it installed? (brew install mpv)');
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    }

    const socket = this.socket;
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => this.onData(chunk));
    socket.on('close', () => {
      for (const p of this.pending.values()) p.reject(new Error('mpv connection closed'));
      this.pending.clear();
    });
    await this.command(['observe_property', 1, 'time-pos']);
    await this.command(['observe_property', 2, 'duration']);
    await this.command(['observe_property', 3, 'pause']);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let nl: number;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      if (!line.trim()) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof msg.request_id === 'number' && this.pending.has(msg.request_id)) {
        const p = this.pending.get(msg.request_id)!;
        this.pending.delete(msg.request_id);
        if (msg.error === 'success') p.resolve(msg.data ?? null);
        else p.reject(new Error(`mpv: ${String(msg.error)}`));
      } else if (typeof msg.event === 'string') {
        this.onEvent(msg);
      }
    }
  }

  private onEvent(ev: Record<string, unknown>): void {
    this.events.emit('event', ev);
    if (ev.event === 'property-change') {
      if (ev.name === 'time-pos' && typeof ev.data === 'number') this.position = ev.data;
      if (ev.name === 'duration' && typeof ev.data === 'number') this.duration = ev.data;
      if (ev.name === 'pause' && typeof ev.data === 'boolean') this.paused = ev.data;
      this.emitProgress(ev.name === 'pause');
    } else if (ev.event === 'end-file') {
      const entryId = typeof ev.playlist_entry_id === 'number' ? ev.playlist_entry_id : null;
      const itemId = entryId !== null ? this.entries.get(entryId) : undefined;
      if (entryId !== null) this.entries.delete(entryId);
      if (itemId === undefined || itemId !== this.currentItemId) return;
      this.currentItemId = null;
      if (ev.reason === 'eof') this.emit('ended', { itemId });
      else if (ev.reason === 'error') {
        this.emit('error', { itemId, error: new Error(`Playback error: ${String(ev.file_error ?? 'unknown')}`) });
      }
    }
  }

  private emitProgress(force: boolean): void {
    if (this.currentItemId === null) return;
    const now = Date.now();
    if (!force && now - this.lastProgressEmit < 1000) return;
    this.lastProgressEmit = now;
    this.emit('progress', {
      itemId: this.currentItemId,
      positionMs: Math.round(this.position * 1000),
      durationMs: this.duration !== null ? Math.round(this.duration * 1000) : null,
      playing: !this.paused,
    });
  }

  private command(cmd: unknown[]): Promise<unknown> {
    const socket = this.socket;
    if (!socket) return Promise.reject(new Error('mpv is not running'));
    const id = ++this.requestId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('mpv command timed out'));
      }, 5000);
      this.pending.set(id, {
        resolve: (d) => {
          clearTimeout(timer);
          resolve(d);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      socket.write(`${JSON.stringify({ command: cmd, request_id: id })}\n`);
    });
  }
}
