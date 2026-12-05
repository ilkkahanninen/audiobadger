import type { YtSearchResult } from '../media/ytdlp.ts';

export interface MatchTarget {
  title: string;
  artist: string | null;
  durationMs: number | null;
}

const UNWANTED = ['live', 'cover', 'karaoke', 'instrumental', 'remix', 'sped up', 'slowed', 'reverb', '8d', 'nightcore', 'lyrics'];

/** Picks the YouTube search result most likely to be the same recording. Lower score is better. */
export function scoreMatch(target: MatchTarget, r: YtSearchResult): number {
  const want = `${target.artist ?? ''} ${target.title}`.toLowerCase();
  const got = `${r.channel ?? ''} ${r.title}`.toLowerCase();
  let score = 0;

  if (target.durationMs && r.durationMs) {
    score += Math.min(Math.abs(target.durationMs - r.durationMs) / 1000, 120); // seconds off
  } else {
    score += 15;
  }
  for (const word of UNWANTED) {
    const re = new RegExp(`\\b${word}\\b`);
    if (re.test(got) && !re.test(want)) score += 25;
  }
  if (r.channel?.endsWith(' - Topic')) score -= 10;
  if (/official (audio|video|music video)/.test(got)) score -= 5;
  if (target.artist && !got.includes(target.artist.toLowerCase())) score += 10;
  if (!got.includes(target.title.toLowerCase())) score += 10;
  if (r.durationMs && r.durationMs > 20 * 60_000) score += 100;
  return score;
}

export function pickBestMatch(target: MatchTarget, results: YtSearchResult[]): YtSearchResult | undefined {
  return [...results].sort((a, b) => scoreMatch(target, a) - scoreMatch(target, b))[0];
}

export function searchQuery(target: MatchTarget): string {
  return target.artist ? `${target.artist} - ${target.title}` : target.title;
}
