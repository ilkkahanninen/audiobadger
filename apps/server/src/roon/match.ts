/** A track in Roon's search results. Its subtitle lists artists, often composers too. */
export interface RoonTrack {
  title: string;
  subtitle: string;
  /** For its artwork, from Roon's image service. */
  imageKey?: string | null;
}

export interface RoonTarget {
  title: string;
  artist: string | null;
}

/** Words that mark another version of a song, unless the wanted title has them too. */
const VERSION_WORDS = [
  'live', 'remix', 'mix', 'cover', 'karaoke', 'instrumental', 'acoustic', 'demo', 'edit', 'version', 'rework',
  'sped', 'slowed', 'reverb', 'nightcore', '8d', 'drumless', 'originally', 'performed', 'tribute', 'lullaby',
  'piano', 'orchestral', 'session', 'unplugged', 'extended',
];
const CREDIT = /^(feat|ft|featuring|with|prod)\b/;
const REMASTER = /\bremaster(ed)?\b|^\d{4}$/;
/** Results scoring this or worse aren't the same recording. */
export const MAX_SCORE = 20;

/** Removes Roon's link markup: "[[123|Daft Punk]]" → "Daft Punk". */
export function stripMarkup(text: string): string {
  return text.replace(/\[\[[^|\]]*\|([^\]]*)\]\]/g, '$1');
}

/** Lowercase, without accents and punctuation, with "&" as "and". */
export function normalize(text: string): string {
  return stripMarkup(text)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[‐-―]/g, '-')
    .replace(/[’‘`´]/g, "'")
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}'()[\]\- ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const plain = (s: string) => s.replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();

/**
 * Splits a title into the song name and its extras:
 * "Get Lucky (feat. Pharrell Williams) - Radio Edit" → "get lucky", ["feat pharrell williams", "radio edit"].
 */
export function splitTitle(title: string): { core: string; extras: string[] } {
  const extras: string[] = [];
  let t = normalize(title).replace(/[([]([^)\]]*)[)\]]/g, (_, inner: string) => {
    extras.push(plain(inner));
    return ' ';
  });
  const dash = t.indexOf(' - ');
  if (dash >= 0) {
    extras.push(plain(t.slice(dash + 3)));
    t = t.slice(0, dash);
  }
  return { core: plain(t), extras: extras.filter(Boolean) };
}

/** The title without its extras, as typed: for searching. */
export function searchTitle(title: string): string {
  const t = title.replace(/\s*[([][^)\]]*[)\]]/g, '');
  const dash = t.indexOf(' - ');
  return (dash >= 0 ? t.slice(0, dash) : t).trim() || title;
}

/** The first artist of "Daft Punk, Pharrell Williams" or "Daft Punk & Pharrell". */
export function primaryArtist(artist: string): string {
  return artist.split(/\s*(?:,|;|\/|&|\bfeat\.?|\bft\.?|\bx\b|\band\b)\s*/i)[0]!.trim() || artist;
}

const words = (s: string) => ` ${s} `;

/** How well a result matches; lower is better, null if it isn't the song. */
export function scoreTrack(target: RoonTarget, track: RoonTrack, index = 0): number | null {
  const want = splitTitle(target.title);
  const got = splitTitle(track.title);
  if (!want.core || got.core !== want.core) return null;

  if (target.artist) {
    const artist = plain(normalize(primaryArtist(target.artist)));
    if (artist && !words(plain(normalize(track.subtitle))).includes(words(artist))) return null;
  }

  // Roon lists the best matches first. A plain "Get Lucky" equals covers' titles too, so only a
  // full title with extras ("feat. …") counts as a sign of the right recording.
  let score = index * 0.5;
  if (want.extras.length > 0 && normalize(track.title) === normalize(target.title)) score -= 5;
  const wanted = words(want.extras.join(' '));
  for (const extra of got.extras) {
    if (want.extras.includes(extra) || CREDIT.test(extra)) continue;
    if (REMASTER.test(extra)) score += 1;
    else if (VERSION_WORDS.some((w) => words(extra).includes(words(w)) && !wanted.includes(words(w)))) score += 25;
    else score += 5;
  }
  for (const extra of want.extras) {
    if (!got.extras.includes(extra) && !CREDIT.test(extra)) score += 3;
  }
  return score;
}

/** The result most likely to be the wanted recording, or null if none is. */
export function pickTrack<T extends RoonTrack>(target: RoonTarget, tracks: readonly T[]): T | null {
  let best: { track: T; score: number } | null = null;
  tracks.forEach((track, i) => {
    const score = scoreTrack(target, track, i);
    if (score !== null && score < MAX_SCORE && (!best || score < best.score)) best = { track, score };
  });
  return (best as { track: T } | null)?.track ?? null;
}
