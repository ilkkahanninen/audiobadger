import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { QueueItem } from '../../db/store.ts';
import { MpvAdapter } from './mpv.ts';

const hasMpv = (() => {
  try {
    execFileSync('mpv', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/** A few seconds of a quiet sine, as a 16-bit mono WAV. */
function wav(seconds: number): Buffer {
  const rate = 44_100;
  const samples = rate * seconds;
  const out = Buffer.alloc(44 + samples * 2);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + samples * 2, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) out.writeInt16LE(Math.round(3000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2);
  return out;
}

const item = (id: number, filePath: string) => ({ id, filePath, durationMs: 5000, gainDb: null }) as QueueItem;

describe.skipIf(!hasMpv)('MpvAdapter, with mpv', () => {
  const dir = mkdtempSync(join(tmpdir(), 'badger-mpv-'));
  const file = join(dir, 'song.wav');
  writeFileSync(file, wav(5));
  let adapter: MpvAdapter | null = null;
  afterEach(async () => adapter?.dispose());

  const property = (name: string) => (adapter as unknown as { command(args: unknown[]): Promise<unknown> }).command(['get_property', name]);

  it('plays each file at full volume, turned up or down by its gain', async () => {
    adapter = new MpvAdapter(dir, ['--ao=null'], async (it) => (it.id === 1 ? -6.5 : 3));
    await adapter.play(item(1, file));
    expect(await property('volume')).toBe(100);
    expect(await property('volume-gain')).toBe(-6.5);
    await adapter.play(item(2, file));
    expect(await property('volume-gain')).toBe(3);
  });

  it('says what’s going on while a song is measured, and doesn’t start one stopped meanwhile', async () => {
    let measured = (_gain: number) => {};
    let asked = () => {};
    const askedForGain = new Promise<void>((resolve) => (asked = resolve));
    adapter = new MpvAdapter(dir, ['--ao=null'], () => {
      asked();
      return new Promise((resolve) => (measured = resolve));
    });
    const statuses: (string | null)[] = [];
    adapter.on('status', ({ message }) => statuses.push(message));

    const playing = adapter.play(item(1, file));
    await askedForGain;
    await new Promise((r) => setTimeout(r, 1100));
    expect(statuses).toEqual(['Evening out its loudness…']);

    await adapter.stop();
    measured(-2);
    await expect(playing).rejects.toThrow('Playback was stopped');
    expect(await property('idle-active')).toBe(true);
  });
});

describe.skipIf(!hasMpv)('MpvAdapter across a restart, with mpv', () => {
  const adapters: MpvAdapter[] = [];
  afterEach(async () => {
    for (const a of adapters.splice(0)) await a.dispose();
  });
  const make = (dir: string) => {
    const a = new MpvAdapter(dir, ['--ao=null']);
    adapters.push(a);
    return a;
  };
  const get = (a: MpvAdapter, name: string) => (a as unknown as { command(args: unknown[]): Promise<unknown> }).command(['get_property', name]);
  const song = (seconds: number) => {
    const dir = mkdtempSync(join(tmpdir(), 'badger-mpv-'));
    const file = join(dir, 'song.wav');
    writeFileSync(file, wav(seconds));
    return { dir, file };
  };
  /** Whether an mpv listens on the directory's socket. */
  const listening = (dir: string) =>
    new Promise<boolean>((resolve) => {
      const s = connect(join(dir, 'mpv.sock'));
      s.once('connect', () => {
        s.destroy();
        resolve(true);
      });
      s.once('error', () => resolve(false));
    });

  it('runs mpv in a process group of its own, so Ctrl-C in AudioBadger’s terminal doesn’t stop it', async () => {
    const { dir, file } = song(2);
    const first = make(dir);
    await first.play(item(1, file));
    const pgid = (pid: number) => execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)]).toString().trim();
    expect(pgid(Number(await get(first, 'pid')))).not.toBe(pgid(process.pid));
  });

  it('leaves the song playing when AudioBadger stops, and carries on with it after', async () => {
    const { dir, file } = song(3);
    const first = make(dir);
    await first.play(item(1, file));
    await new Promise((r) => setTimeout(r, 300));
    await first.dispose();

    const second = make(dir);
    const progress = await second.adopt(item(1, file));
    expect(progress).toMatchObject({ itemId: 1, playing: true, durationMs: 3000 });
    expect(progress!.positionMs).toBeGreaterThan(0);
    const ended = new Promise<number>((resolve) => second.once('ended', ({ itemId }) => resolve(itemId)));
    expect(await ended).toBe(1);
    // It waits for the next song now, rather than quitting after this one.
    await new Promise((r) => setTimeout(r, 300));
    expect(await get(second, 'idle-active')).toBe(true);
  });

  it('doesn’t carry on with another song', async () => {
    const { dir, file } = song(3);
    const first = make(dir);
    await first.play(item(1, file));
    await first.dispose();

    const second = make(dir);
    expect(await second.adopt(item(2, join(dir, 'other.wav')))).toBeNull();
    await second.stop();
    expect(await get(second, 'idle-active')).toBe(true);
  });

  it('quits after the song if AudioBadger isn’t back by then, and at once with no song', async () => {
    const { dir, file } = song(1);
    const first = make(dir);
    await first.play(item(1, file));
    await first.dispose();
    expect(await listening(dir)).toBe(true);
    await new Promise((r) => setTimeout(r, 1800));
    expect(await listening(dir)).toBe(false);

    const idle = song(1);
    const second = make(idle.dir);
    await second.play(item(2, idle.file));
    await second.stop();
    await second.dispose();
    await new Promise((r) => setTimeout(r, 300));
    expect(await listening(idle.dir)).toBe(false);
  });
});
