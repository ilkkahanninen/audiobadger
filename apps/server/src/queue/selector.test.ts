import { describe, expect, it } from 'vitest';
import { predictOrder, selectNext, type Candidate } from './selector.ts';

const c = (id: number, userId: number, votes: number, addedAt = id): Candidate => ({ id, userId, votes, addedAt });

describe('selectNext', () => {
  it('returns undefined for an empty queue', () => {
    expect(selectNext([], new Map())).toBeUndefined();
  });

  it('prefers more votes', () => {
    expect(selectNext([c(1, 1, 0), c(2, 2, 3), c(3, 3, 1)], new Map())?.id).toBe(2);
  });

  it('breaks vote ties by the adder whose song played longest ago', () => {
    const lastPlayed = new Map([[1, 500], [2, 100], [3, 300]]);
    expect(selectNext([c(1, 1, 2), c(2, 2, 2), c(3, 3, 2)], lastPlayed)?.id).toBe(2);
  });

  it('treats users who never had a song played as longest ago', () => {
    const lastPlayed = new Map([[1, 100]]);
    expect(selectNext([c(1, 1, 0, 1), c(2, 2, 0, 50)], lastPlayed)?.id).toBe(2);
  });

  it('falls back to earliest added, then lowest id', () => {
    expect(selectNext([c(5, 1, 0, 20), c(6, 2, 0, 10)], new Map())?.id).toBe(6);
    expect(selectNext([c(8, 1, 0, 10), c(7, 2, 0, 10)], new Map())?.id).toBe(7);
  });

  it('votes beat fairness', () => {
    const lastPlayed = new Map([[1, 999]]);
    expect(selectNext([c(1, 1, 1), c(2, 2, 0)], lastPlayed)?.id).toBe(1);
  });
});

describe('predictOrder', () => {
  it('rotates between users when nobody votes', () => {
    // User 1 added three songs before user 2 added one.
    const items = [c(1, 1, 0, 1), c(2, 1, 0, 2), c(3, 1, 0, 3), c(4, 2, 0, 4)];
    expect(predictOrder(items, new Map(), 1000).map((i) => i.id)).toEqual([1, 4, 2, 3]);
  });

  it('round-robins three users', () => {
    const items = [c(1, 1, 0), c(2, 1, 0), c(3, 2, 0), c(4, 2, 0), c(5, 3, 0)];
    expect(predictOrder(items, new Map(), 1000).map((i) => i.id)).toEqual([1, 3, 5, 2, 4]);
  });

  it('respects history from songs already played', () => {
    // User 1 just had a song played; user 2 never.
    const items = [c(1, 1, 0, 1), c(2, 2, 0, 2)];
    expect(predictOrder(items, new Map([[1, 999]]), 1000).map((i) => i.id)).toEqual([2, 1]);
  });

  it('puts voted songs first, then rotates', () => {
    const items = [c(1, 1, 0), c(2, 2, 2), c(3, 2, 0), c(4, 3, 1)];
    expect(predictOrder(items, new Map(), 1000).map((i) => i.id)).toEqual([2, 4, 1, 3]);
  });
});
