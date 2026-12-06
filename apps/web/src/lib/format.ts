export function clock(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '–:––';
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export const SOURCE_NAMES: Record<string, string> = {
  spotify: 'Spotify',
  tidal: 'TIDAL',
  roon: 'Roon',
  ytdlp: 'Web',
  direct: 'File link',
  upload: 'Upload',
  youtube: 'YouTube',
  soundcloud: 'SoundCloud',
  file: 'Audio file',
  web: 'Web',
};

/** Name of the site a yt-dlp/direct link came from, for small labels. */
export function sourceLabel(sourceKind: string, url: string | null): string {
  if (sourceKind === 'ytdlp' && url) {
    const host = new URL(url).hostname.replace(/^www\.|^m\./, '');
    if (/youtube\.com|youtu\.be/.test(host)) return 'YouTube';
    if (/soundcloud\.com/.test(host)) return 'SoundCloud';
    if (/bandcamp\.com/.test(host)) return 'Bandcamp';
    return host;
  }
  return SOURCE_NAMES[sourceKind] ?? sourceKind;
}

/** The toast after adding a song. */
export function addedMessage(res: { title: string; duplicate: boolean; voted?: boolean }): string {
  if (!res.duplicate) return `Added “${res.title}”.`;
  return res.voted ? `“${res.title}” was already queued, so your vote went to it.` : `“${res.title}” is already queued.`;
}
