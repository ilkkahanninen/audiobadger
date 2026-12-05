import type { SourceHealth } from '@badger/shared';
import { describe, expect, it } from 'vitest';
import type { YtDlp } from './media/ytdlp.ts';
import type { PlayerAdapter } from './playback/adapters/types.ts';
import { SourceMonitor } from './sources.ts';

describe('SourceMonitor', () => {
  it('checks again when asked during a check, so a settings change shows up', async () => {
    let enabled = false;
    let release = () => {};
    const slow = {
      health: async (): Promise<SourceHealth> => {
        const ok = enabled;
        await new Promise<void>((resolve) => (release = resolve));
        return { id: 'roon', label: 'Roon', ok, detail: '', incognito: 'off' };
      },
    } as unknown as PlayerAdapter;
    const monitor = new SourceMonitor({ version: async () => '1' } as unknown as YtDlp, [slow]);

    const first = monitor.refresh();
    enabled = true;
    const second = monitor.refresh();
    await Promise.resolve();
    release();
    expect((await first)[0]!.ok).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    release();
    expect((await second)[0]!.ok).toBe(true);
    expect(monitor.isOk('roon')).toBe(true);
  });
});
