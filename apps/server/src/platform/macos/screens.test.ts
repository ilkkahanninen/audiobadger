import { describe, expect, it } from 'vitest';
import { toTopLeft } from './screens.ts';

describe('toTopLeft', () => {
  it('keeps the main screen at the origin', () => {
    expect(toTopLeft([{ name: 'Built-in', x: 0, y: 0, w: 1728, h: 1117 }])).toEqual([
      { id: 0, name: 'Built-in', x: 0, y: 0, width: 1728, height: 1117, main: true },
    ]);
  });

  it('flips the y axis for a TV to the right, aligned to the bottom', () => {
    const [, tv] = toTopLeft([
      { name: 'Built-in', x: 0, y: 0, w: 1728, h: 1117 },
      { name: 'TV', x: 1728, y: 0, w: 1920, h: 1080 },
    ]);
    expect(tv).toMatchObject({ x: 1728, y: 37, width: 1920, height: 1080, main: false });
  });

  it('places a screen above the main one at a negative y', () => {
    const [, above] = toTopLeft([
      { name: 'Built-in', x: 0, y: 0, w: 1728, h: 1117 },
      { name: 'Above', x: 0, y: 1117, w: 2560, h: 1440 },
    ]);
    expect(above).toMatchObject({ x: 0, y: -1440 });
  });
});
