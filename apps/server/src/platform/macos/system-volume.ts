import { run } from '../../media/proc.ts';

/** macOS output volume 0–100, or null if unavailable. */
export async function getSystemVolume(): Promise<number | null> {
  if (process.platform !== 'darwin') return null;
  try {
    const { stdout } = await run('osascript', ['-e', 'output volume of (get volume settings)'], { timeoutMs: 5000 });
    const v = Number(stdout.trim());
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

export async function setSystemVolume(volume: number): Promise<void> {
  if (process.platform !== 'darwin') return;
  const v = Math.max(0, Math.min(100, Math.round(volume)));
  await run('osascript', ['-e', `set volume output volume ${v}`], { timeoutMs: 5000 });
}
