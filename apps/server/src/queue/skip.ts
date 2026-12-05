export interface SkipSettings {
  skipMinVotes: number;
  skipRatio: number;
}

/**
 * Skip votes needed to skip the current song: max(minVotes, ceil(ratio × active users)),
 * but never more than the number of active users (so a lone guest can still skip).
 */
export function skipThreshold(activeUsers: number, s: SkipSettings): number {
  const wanted = Math.max(s.skipMinVotes, Math.ceil(s.skipRatio * activeUsers));
  return Math.max(1, Math.min(wanted, activeUsers));
}
