import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { homedir, networkInterfaces, platform } from 'node:os';
import { join } from 'node:path';

function defaultDataDir(): { dir: string; previous: string } {
  if (platform() === 'darwin') {
    const base = join(homedir(), 'Library', 'Application Support');
    return { dir: join(base, 'AudioBadger'), previous: join(base, 'BadgerAudio') };
  }
  const base = process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share');
  return { dir: join(base, 'audiobadger'), previous: join(base, 'badgeraudio') };
}

/**
 * The data directory. The app used to be called Badger Audio: its directory is moved to the new
 * name, and `movedFrom` says where it was, so stored file paths can be updated.
 */
function dataDirectory(): { dataDir: string; movedFrom: string | null } {
  if (process.env.BADGER_DATA_DIR) return { dataDir: process.env.BADGER_DATA_DIR, movedFrom: null };
  const { dir, previous } = defaultDataDir();
  if (existsSync(dir) || !existsSync(previous)) return { dataDir: dir, movedFrom: null };
  renameSync(previous, dir);
  return { dataDir: dir, movedFrom: previous };
}

export interface AppConfig {
  /** The main port: the host page, and guests too when the guest port can't be opened. */
  port: number;
  /** Port the laptop opens the web UI on: `port`, or Vite's in development. */
  uiPort: number;
  /** BADGER_PUBLIC_PORT (development, where Vite serves the UI): guests use it, whatever Settings say. */
  guestPortOverride: number | null;
  host: string;
  dataDir: string;
  /** Where the data directory was before it moved to the app's new name, on this start only. */
  dataDirMovedFrom: string | null;
  dbPath: string;
  mediaDir: string;
  uploadsDir: string;
  binDir: string;
  /** Built web UI directory (served in production; in dev Vite proxies to us). */
  webDistDir: string;
  dev: boolean;
}

export function loadConfig(): AppConfig {
  const { dataDir, movedFrom } = dataDirectory();
  const port = Number(process.env.PORT ?? 8420);
  const guestPortOverride = process.env.BADGER_PUBLIC_PORT ? Number(process.env.BADGER_PUBLIC_PORT) : null;
  const config: AppConfig = {
    port,
    uiPort: guestPortOverride ?? port,
    guestPortOverride,
    host: process.env.HOST ?? '0.0.0.0',
    dataDir,
    dataDirMovedFrom: movedFrom,
    dbPath: join(dataDir, 'db.sqlite'),
    mediaDir: join(dataDir, 'media'),
    uploadsDir: join(dataDir, 'uploads'),
    binDir: join(dataDir, 'bin'),
    webDistDir: new URL('../../web/dist', import.meta.url).pathname,
    dev: process.env.NODE_ENV !== 'production',
  };
  for (const dir of [config.dataDir, config.mediaDir, config.uploadsDir, config.binDir]) {
    mkdirSync(dir, { recursive: true });
  }
  return config;
}

/** LAN IPv4 addresses, most likely candidate first (en0/eth0/wlan0, private ranges). */
export function lanAddresses(): string[] {
  const result: { address: string; score: number }[] = [];
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      let score = 0;
      if (/^(en0|eth0|wlan0|wlp)/.test(name)) score += 2;
      if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) score += 1;
      if (/^(utun|bridge|vmnet|docker|llw|awdl)/.test(name)) score -= 3;
      result.push({ address: a.address, score });
    }
  }
  return result.sort((a, b) => b.score - a.score).map((r) => r.address);
}
