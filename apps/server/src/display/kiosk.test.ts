import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KioskDisplay } from './kiosk.ts';

const silent = { info() {}, warn() {} };
const dirs: string[] = [];

/** A data directory, and a stand-in for the browser that runs until it's stopped. */
function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), 'badger-kiosk-'));
  dirs.push(dataDir);
  const bin = join(dataDir, 'browser');
  writeFileSync(bin, '#!/bin/sh\nwhile :; do sleep 1; done\n');
  chmodSync(bin, 0o755);
  const kiosk = () => new KioskDisplay(dataDir, silent, [{ name: 'Stand-in', bin }]);
  const profile = `--user-data-dir=${join(dataDir, 'display-browser')}`;
  const pids = () => {
    try {
      return execFileSync('pgrep', ['-f', '--', profile]).toString().trim().split('\n').map(Number);
    } catch {
      return [];
    }
  };
  return { dataDir, kiosk, pids };
}

const pgid = (pid: number) => execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)]).toString().trim();

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      execFileSync('pkill', ['-f', '--', `--user-data-dir=${join(dir, 'display-browser')}`]);
    } catch {
      // None left.
    }
  }
});

describe('the party screen across a restart', () => {
  it('stays open when AudioBadger stops; the next run takes it over and can close it', async () => {
    const { kiosk, pids } = setup();
    const first = kiosk();
    await first.open({ url: 'http://127.0.0.1:1/display?kiosk=1' });
    await new Promise((r) => setTimeout(r, 200));
    const [pid] = pids();
    expect(pid).toBeGreaterThan(0);
    // Ctrl-C in AudioBadger's terminal reaches its process group, not the browser's.
    expect(pgid(pid!)).not.toBe(pgid(process.pid));
    first.detach();
    expect(pids()).toEqual([pid]);

    const second = kiosk();
    await second.resume();
    expect(second.status()).toMatchObject({ running: true, connected: false });
    await second.close();
    expect(pids()).toEqual([]);

    // Closed on the host page: nothing to take over.
    const third = kiosk();
    await third.resume();
    expect(third.status().running).toBe(false);
  });

  it('forgets a party screen that was closed while AudioBadger was off', async () => {
    const { dataDir, kiosk, pids } = setup();
    const first = kiosk();
    await first.open({ url: 'http://127.0.0.1:1/display?kiosk=1' });
    first.detach();
    await new Promise((r) => setTimeout(r, 200));
    execFileSync('kill', pids().map(String));
    await new Promise((r) => setTimeout(r, 200));

    const second = kiosk();
    await second.resume();
    expect(second.status().running).toBe(false);
    expect(existsSync(join(dataDir, 'display.json'))).toBe(false);
  });
});
