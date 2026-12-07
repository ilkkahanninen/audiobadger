import { writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { parseFile } from 'music-metadata';

export interface FileMetadata {
  title: string | null;
  artist: string | null;
  durationMs: number | null;
  /** Path of the extracted cover image, if any. */
  coverPath: string | null;
  codec: string | null;
}

export class NotAudioError extends Error {
  constructor() {
    super('That file does not look like playable audio.');
  }
}

const IMAGE_EXT: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

/** Reads tags/duration from an audio file and extracts its cover art next to it. */
export async function readFileMetadata(path: string, artDir: string): Promise<FileMetadata> {
  let meta;
  try {
    meta = await parseFile(path, { duration: true });
  } catch {
    throw new NotAudioError();
  }
  if (!meta.format.duration && !meta.format.codec && !meta.format.container) throw new NotAudioError();

  let coverPath: string | null = null;
  const pic = meta.common.picture?.[0];
  if (pic) {
    const ext = IMAGE_EXT[pic.format] ?? '.jpg';
    coverPath = join(artDir, `${basename(path, extname(path))}${ext}`);
    await writeFile(coverPath, pic.data);
  }

  return {
    title: meta.common.title ?? null,
    artist: meta.common.artist ?? meta.common.albumArtist ?? null,
    durationMs: meta.format.duration ? Math.round(meta.format.duration * 1000) : null,
    coverPath,
    codec: meta.format.codec ?? meta.format.container ?? null,
  };
}

/** A part of a link, decoded for reading; a broken escape ("100%") is kept as it is. */
export function decodeLinkPart(part: string): string {
  return part.replace(/(%[0-9a-f]{2})+/gi, (escapes) => {
    try {
      return decodeURIComponent(escapes);
    } catch {
      return escapes;
    }
  });
}

/** "Artist - Title.mp3" → { artist, title } as a fallback when tags are missing. */
export function titleFromFilename(filename: string): { title: string; artist: string | null } {
  const stem = basename(filename, extname(filename)).replace(/[_]+/g, ' ').trim();
  const m = stem.match(/^(.+?)\s+-\s+(.+)$/);
  return m ? { artist: m[1]!, title: m[2]! } : { title: stem || 'Untitled', artist: null };
}
