import type { ScreenInfo } from '@badger/shared';
import { run } from '../../media/proc.ts';

export interface CocoaScreen {
  name: string;
  /** Cocoa global coordinates: origin at the bottom-left of the main screen, y up. */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Converts Cocoa screen frames to top-left coordinates (what Chrome's --window-position uses). */
export function toTopLeft(screens: CocoaScreen[]): ScreenInfo[] {
  const main = screens[0];
  if (!main) return [];
  return screens.map((s, i) => ({
    id: i,
    name: s.name || `Screen ${i + 1}`,
    x: Math.round(s.x),
    y: Math.round(main.h - (s.y + s.h)),
    width: Math.round(s.w),
    height: Math.round(s.h),
    main: i === 0,
  }));
}

const JXA = `ObjC.import("AppKit");
const s = $.NSScreen.screens;
const out = [];
for (let i = 0; i < s.count; i++) {
  const sc = s.objectAtIndex(i);
  const f = sc.frame;
  out.push({ name: ObjC.unwrap(sc.localizedName), x: f.origin.x, y: f.origin.y, w: f.size.width, h: f.size.height });
}
JSON.stringify(out);`;

/** Screens attached to this Mac, main screen first. */
export async function listScreens(): Promise<ScreenInfo[]> {
  if (process.platform !== 'darwin') return [];
  try {
    const { stdout } = await run('osascript', ['-l', 'JavaScript', '-e', JXA], { timeoutMs: 10_000 });
    return toTopLeft(JSON.parse(stdout) as CocoaScreen[]);
  } catch {
    return [];
  }
}
