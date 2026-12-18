import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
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
