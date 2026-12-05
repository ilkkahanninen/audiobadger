import { describe, expect, it } from 'vitest';
import { skipThreshold } from './skip.ts';

const s = { skipMinVotes: 2, skipRatio: 0.5 };

describe('skipThreshold', () => {
  it('uses the ratio of active users', () => {
    expect(skipThreshold(10, s)).toBe(5);
    expect(skipThreshold(7, s)).toBe(4);
  });
  it('requires at least the minimum', () => {
    expect(skipThreshold(3, s)).toBe(2);
  });
  it('never requires more votes than there are active users', () => {
    expect(skipThreshold(1, s)).toBe(1);
    expect(skipThreshold(0, s)).toBe(1);
    expect(skipThreshold(2, { skipMinVotes: 5, skipRatio: 0.5 })).toBe(2);
  });
});
