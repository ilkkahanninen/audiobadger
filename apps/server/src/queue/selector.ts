export interface Candidate {
  id: number;
  userId: number;
  votes: number;
  addedAt: number;
}

/**
 * Ordering rule for the next song:
 *   1. most upvotes
 *   2. adder whose song last played longest ago (never played = first)
 *   3. earliest added, then lowest id
 */
function compare(lastPlayedAt: ReadonlyMap<number, number>) {
  const lp = (userId: number) => lastPlayedAt.get(userId) ?? Number.NEGATIVE_INFINITY;
  return (a: Candidate, b: Candidate): number => {
    if (a.votes !== b.votes) return b.votes - a.votes;
    const la = lp(a.userId);
    const lb = lp(b.userId);
    if (la !== lb) return la < lb ? -1 : 1;
    if (a.addedAt !== b.addedAt) return a.addedAt - b.addedAt;
    return a.id - b.id;
  };
}

/** The song that should play next, or undefined if there are no candidates. */
export function selectNext<T extends Candidate>(candidates: readonly T[], lastPlayedAt: ReadonlyMap<number, number>): T | undefined {
  let best: T | undefined;
  const cmp = compare(lastPlayedAt);
  for (const c of candidates) if (!best || cmp(c, best) < 0) best = c;
  return best;
}

/**
 * Predicted play order assuming votes don't change: repeatedly picks the next song and
 * treats its adder as having just played, so the tie-break rotates between users.
 */
export function predictOrder<T extends Candidate>(
  candidates: readonly T[],
  lastPlayedAt: ReadonlyMap<number, number>,
  now: number,
): T[] {
  const remaining = [...candidates];
  const lp = new Map(lastPlayedAt);
  const order: T[] = [];
  let t = now;
  while (remaining.length > 0) {
    const next = selectNext(remaining, lp)!;
    remaining.splice(remaining.indexOf(next), 1);
    order.push(next);
    lp.set(next.userId, ++t);
  }
  return order;
}
