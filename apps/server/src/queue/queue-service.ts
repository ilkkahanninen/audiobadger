import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { constants, existsSync } from 'node:fs';
import { copyFile, rm } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { parseLink, supportedSite, type CollectionView, type SearchResultView, type SearchSource, type Settings, type SourceKind } from '@badger/shared';
import type { AppConfig } from '../config.ts';
import { FINISHED, type NewQueueItem, type QueueItem, type Store, type User } from '../db/store.ts';
import { assertPublicHost, downloadAudioFile, DownloadError, resolveRedirects } from '../media/download.ts';
import type { CoverArt } from '../media/cover-art.ts';
import type { LoudnessGains } from '../media/loudness.ts';
import { decodeLinkPart, NotAudioError, readFileMetadata, titleFromFilename } from '../media/metadata.ts';
import { Semaphore } from '../media/proc.ts';
import { YtDlpError, type SearchSite, type Sites, type YtDlp, type YtSearchResult } from '../media/ytdlp.ts';
import { spotifyCollection, tidalCollection, type Collection } from '../resolve/collections.ts';
import { pickBestMatch, searchQuery } from '../resolve/fallback.ts';
import { spotifyMetadata, tidalMetadata, type TrackMetadata } from '../resolve/providers.ts';
import { normalize } from '../roon/match.ts';
import type { SourceMonitor } from '../sources.ts';

/** An error whose message is safe and useful to show to the guest. */
export class UserError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export interface AddResult {
  item: QueueItem;
  /** The song was already queued. */
  duplicate: boolean;
  /** The duplicate request was counted as an upvote. */
  voted: boolean;
}

/** An album's or playlist's songs, listed for the guest to pick from; nothing was added. */
export interface Listed {
  collection: CollectionView;
}

/** Songs that play "as they are": in the Spotify or TIDAL app, or through Roon. */
export type NativeKind = 'spotify' | 'tidal' | 'roon';
const NATIVE_NAMES: Record<NativeKind, string> = { spotify: 'Spotify', tidal: 'TIDAL', roon: 'Roon' };

/**
 * Whether a Spotify/TIDAL/Roon song can play as it is (in its app, or through Roon), or else why
 * not. Songs that can't are matched on YouTube instead.
 */
export type NativeCheck = (kind: NativeKind, meta: TrackMetadata) => Promise<true | string>;

/** A song a search found, before it's matched against the queue. */
export interface FoundSong {
  /** The song's sourceRef once added, so a song already in the queue can be marked. */
  sourceRef: string;
  link: string | null;
  roon: { title: string; artist: string; imageKey: string | null } | null;
  title: string;
  artist: string | null;
  artworkUrl: string | null;
  durationMs: number | null;
}

/** Searches besides yt-dlp's (YouTube, SoundCloud), available while they're set up. */
export interface Searchers {
  roon?: (query: string) => Promise<FoundSong[]>;
  tidal?: (query: string) => Promise<FoundSong[]>;
}

export interface QueueServiceOptions {
  nativeCheck?: NativeCheck | null;
  /** Pauses between checks of a song that can't play as it is yet. */
  nativeRetryMs?: readonly number[];
  searchers?: Searchers;
  /** Measures files' loudness as they're ready, so they play as loud as the rest. */
  gains?: LoudnessGains | null;
  /** Covers for uploads and file links whose files have none. */
  covers?: CoverArt | null;
}

const SEARCH_NAMES: Record<SearchSource, string> = { roon: 'Roon', tidal: 'TIDAL', youtube: 'YouTube', soundcloud: 'SoundCloud' };
/** yt-dlp's name for each site it searches, as in a pasted link's sourceRef ("Youtube:<id>"). */
const EXTRACTORS: Record<SearchSite, string> = { youtube: 'Youtube', soundcloud: 'Soundcloud' };
/** Where a song is added from. */
export interface AddOptions {
  /**
   * From a guest over the Internet (through the relay): only links to sites yt-dlp knows are
   * opened, as any other page could be one on the party's network.
   */
  overInternet?: boolean;
}

const KNOWN_SITES_ONLY =
  'That site works only for guests on the party’s Wi-Fi. Over the Internet, add links to music and video sites like YouTube, SoundCloud, Bandcamp or Mixcloud.';

const PREVIEW_ONLY = 'SoundCloud lets only its subscribers play this song in full, so it would be a 30-second preview.';

/** A YouTube or SoundCloud search result, keyed as it would be once its link is added. */
function ytdlpSong(site: SearchSite, r: YtSearchResult): FoundSong {
  return {
    sourceRef: `${EXTRACTORS[site]}:${r.id}`,
    link: r.url,
    roon: null,
    title: r.title,
    // Auto-generated channels of an artist's music are called "Artist - Topic".
    artist: r.channel?.replace(/ - Topic$/, '') ?? null,
    artworkUrl: r.artworkUrl,
    durationMs: r.durationMs,
  };
}

/** A Roon song is the same song when its title and artists are. */
export function roonSourceRef(title: string, artist: string | null): string {
  return `roon:${normalize(artist ?? '')}|${normalize(title)}`;
}

/** How many songs a search shows, and how long the same search is answered from memory. */
const SEARCH_RESULTS = 12;
const SEARCH_CACHE_MS = 10 * 60_000;
const SEARCH_CACHE_SIZE = 100;
/**
 * Pauses before asking again whether a Spotify/TIDAL song can play as it is. Roon's search
 * sometimes answers before its TIDAL results are in, so a miss isn't final at once.
 */
const NATIVE_RETRY_MS = [1_500, 3_000, 5_000];

interface Logger {
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

/**
 * Adding songs, voting, and the background work that turns a link into something playable
 * (yt-dlp downloads, direct downloads, YouTube matches for Spotify/TIDAL).
 */
export class QueueService extends EventEmitter<{ changed: [] }> {
  private readonly downloads = new Semaphore(2);
  private readonly searches = new Semaphore(2);
  private readonly searchCache = new Map<string, { at: number; results: FoundSong[] }>();
  private readonly inFlight = new Set<number>();
  private readonly nativeCheck: NativeCheck | null;
  private readonly nativeRetryMs: readonly number[];
  private readonly searchers: Searchers;
  private readonly gains: LoudnessGains | null;
  private readonly covers: CoverArt | null;

  constructor(
    private readonly store: Store,
    private readonly config: AppConfig,
    private readonly ytdlp: YtDlp,
    private readonly sources: SourceMonitor,
    private readonly log: Logger,
    options: QueueServiceOptions = {},
  ) {
    super();
    this.nativeCheck = options.nativeCheck ?? null;
    this.nativeRetryMs = options.nativeRetryMs ?? NATIVE_RETRY_MS;
    this.searchers = options.searchers ?? {};
    this.gains = options.gains ?? null;
    this.covers = options.covers ?? null;
  }

  /** Resumes downloads interrupted by a restart. */
  init(): void {
    for (const item of this.store.listItems(['pending'])) this.startJob(item);
  }

  // ---------- adding ----------

  /** A link from the add sheet: a song is added; an album or playlist is listed, to pick songs from. */
  submitLink(user: User, link: string, options: AddOptions = {}): Promise<AddResult | Listed> {
    return this.handleLink(user, link, true, options);
  }

  /** Adds the song a link points to. */
  async addLink(user: User, link: string, options: AddOptions = {}): Promise<AddResult> {
    const result = await this.handleLink(user, link, false, options);
    if ('collection' in result) throw new UserError('Share a single song instead.');
    return result;
  }

  private async handleLink(user: User, link: string, list: boolean, options: AddOptions): Promise<AddResult | Listed> {
    const settings = this.store.getSettings();
    this.assertQuota(user, settings);

    let parsed = parseLink(link);
    if (parsed.kind === 'short') {
      const shortUrl = parsed.url;
      parsed = parseLink(await resolveRedirects(shortUrl).catch(() => shortUrl));
    }

    switch (parsed.kind) {
      case 'invalid':
        throw new UserError(parsed.reason);
      case 'short':
        throw new UserError('Could not open that short link. Try the full link instead.');
      case 'collection': {
        const service = parsed.provider === 'spotify' ? 'Spotify' : 'TIDAL';
        const { collection: kind, id } = parsed;
        if (list && id && (kind === 'album' || kind === 'playlist')) {
          const found = parsed.provider === 'spotify' ? await spotifyCollection(kind, id) : await tidalCollection(kind, id);
          if (!found) throw new UserError(`Couldn’t read that ${service} ${kind}. Try a link to a single song instead.`);
          return { collection: this.collectionView(user, parsed.provider, found, settings) };
        }
        throw new UserError(
          `That's a ${service} ${kind}, not a song. Share a single song${list ? ', an album or a playlist' : ''} instead.`,
        );
      }
      case 'spotify':
      case 'tidal':
        return this.addProviderTrack(user, parsed.kind, parsed.trackId, parsed.url, settings);
      case 'direct':
        return this.addDirect(user, parsed.url, settings);
      case 'ytdlp':
        if (options.overInternet && !supportedSite(parsed.url)) throw new UserError(KNOWN_SITES_ONLY);
        return this.addYtDlp(user, parsed.url, settings, list, options.overInternet ? 'known' : 'any');
    }
  }

  /** What the guest picks songs from; each picked song is then added through its own link. */
  private collectionView(user: User, sourceKind: SourceKind, c: Collection, settings: Settings): CollectionView {
    if (c.tracks.length === 0) throw new UserError(`That ${c.kind} has no songs that can be added.`);
    return {
      kind: c.kind,
      title: c.title,
      by: c.by,
      artworkUrl: c.artworkUrl,
      sourceKind,
      tracks: c.tracks.map((t) => ({ ...t, problem: tooLong(t.durationMs, settings) })),
      truncated: c.truncated,
      room: Math.max(0, settings.maxQueuedPerUser - this.store.countActiveForUser(user.id)),
    };
  }

  // ---------- searching ----------

  /**
   * Songs on YouTube matching the words, each to add through its link. A guest's phone often
   * repeats a search (going back, a second guest), so results are kept for a while.
   */
  async search(user: User, query: string, source: SearchSource = 'youtube'): Promise<SearchResultView[]> {
    const words = query.trim().replace(/\s+/g, ' ');
    if (!words) throw new UserError('Type what to search for.');
    const key = `${source}:${words.toLowerCase()}`;
    let results = this.searchCache.get(key);
    if (!results || Date.now() - results.at > SEARCH_CACHE_MS) {
      results = { at: Date.now(), results: await this.searches.use(() => this.find(source, words)) };
      this.searchCache.delete(key);
      this.searchCache.set(key, results);
      if (this.searchCache.size > SEARCH_CACHE_SIZE) this.searchCache.delete(this.searchCache.keys().next().value!);
    }
    const settings = this.store.getSettings();
    return results.results.map((r) => {
      const queued = this.store.findActiveBySourceRef(r.sourceRef);
      return {
        key: r.sourceRef,
        link: r.link,
        roon: r.roon,
        title: r.title,
        artist: r.artist,
        artworkUrl: r.artworkUrl,
        durationMs: r.durationMs,
        problem: tooLong(r.durationMs, settings),
        inQueue: !queued ? null : queued.status === 'playing' ? 'playing' : queued.userId === user.id ? 'yours' : 'waiting',
      };
    });
  }

  /** One source's results, each song once. */
  private async find(source: SearchSource, words: string): Promise<FoundSong[]> {
    let found: FoundSong[];
    try {
      if (source === 'youtube' || source === 'soundcloud') {
        found = (await this.ytdlp.search(words, SEARCH_RESULTS, source)).map((r) => ytdlpSong(source, r));
      } else {
        const searcher = this.searchers[source];
        if (!searcher) throw new UserError(`Searching ${SEARCH_NAMES[source]} isn’t available right now.`);
        found = await searcher(words);
      }
    } catch (err) {
      if (err instanceof UserError) throw err;
      this.log.warn({ source, err: (err as Error).message }, 'search failed');
      throw new UserError(
        source === 'youtube'
          ? 'Searching isn’t working right now. Paste a link instead.'
          : `Searching ${SEARCH_NAMES[source]} isn’t working right now. Try another tab, or paste a link.`,
      );
    }
    const seen = new Set<string>();
    return found.filter((r) => !seen.has(r.sourceRef) && seen.add(r.sourceRef));
  }

  /** Adds a song found by searching Roon: it plays through Roon, found again by its title and artist. */
  async addRoonTrack(user: User, song: { title: string; artist: string | null; artworkUrl: string | null }): Promise<AddResult> {
    const settings = this.store.getSettings();
    this.assertQuota(user, settings);
    const sourceRef = roonSourceRef(song.title, song.artist);
    const dup = this.handleDuplicate(user, sourceRef);
    if (dup) return dup;
    const meta = { title: song.title, artist: song.artist || null, artworkUrl: song.artworkUrl, durationMs: null };
    return this.addNative(user, 'roon', { sourceRef, url: null, playRef: sourceRef }, meta, settings);
  }

  /** Adds a song that's done to the queue again, as the user's pick. */
  async addAgain(user: User, itemId: number, options: AddOptions = {}): Promise<AddResult> {
    const item = this.store.getItem(itemId);
    if (!item || !FINISHED.includes(item.status)) throw new UserError('That song isn’t in the history anymore.', 404);
    if (item.url) return this.addLink(user, item.url, options);
    if (item.sourceKind === 'roon') return this.addRoonTrack(user, { title: item.title, artist: item.artist, artworkUrl: item.artworkUrl });

    // An upload: a copy of its file, while that's kept. The same sourceRef makes it the same song.
    const settings = this.store.getSettings();
    this.assertQuota(user, settings);
    const dup = this.handleDuplicate(user, item.sourceRef);
    if (dup) return dup;
    if (!item.filePath || !existsSync(item.filePath)) {
      throw new UserError('That song was uploaded, and its file has been deleted since, so it can’t be added again.');
    }
    this.assertDuration(item.durationMs, settings);
    const path = join(this.config.uploadsDir, `${randomUUID()}${extname(item.filePath)}`);
    await copyFile(item.filePath, path, constants.COPYFILE_FICLONE);
    let result: AddResult | undefined;
    try {
      const meta = await readFileMetadata(path, this.config.mediaDir).catch(() => null);
      result = this.insertChecked(user, settings, {
        userId: user.id,
        sourceKind: 'upload',
        sourceRef: item.sourceRef,
        url: null,
        playKind: 'file',
        playRef: null,
        filePath: path,
        title: item.title,
        artist: item.artist,
        // A cover found online goes with the song; a picture drawn from the file belongs to the
        // first copy and is deleted with it, so this copy gets its own when it's ready to play.
        artworkUrl: meta?.coverPath ? `/art/${basename(meta.coverPath)}` : item.artworkUrl?.startsWith('/art/') ? null : item.artworkUrl,
        durationMs: item.durationMs,
        // A copy of the same file, so it's as loud.
        gainDb: item.gainDb,
        status: 'pending',
        addedAt: Date.now(),
      });
      return result;
    } finally {
      // The copy isn't needed when the song was added meanwhile, or the guest's limit was reached.
      if (!result || result.duplicate) await rm(path, { force: true });
    }
  }

  /** Adds an uploaded file that has already been written to disk. */
  async addUpload(user: User, path: string, originalName: string): Promise<QueueItem> {
    const settings = this.store.getSettings();
    try {
      this.assertQuota(user, settings);
      const meta = await readFileMetadata(path, this.config.mediaDir);
      this.assertDuration(meta.durationMs, settings);
      const fromName = titleFromFilename(originalName);
      const { item } = this.insertChecked(user, settings, {
        userId: user.id,
        sourceKind: 'upload',
        sourceRef: `upload:${basename(path)}`,
        url: null,
        playKind: 'file',
        playRef: null,
        filePath: path,
        title: meta.title ?? fromName.title,
        artist: meta.artist ?? fromName.artist,
        artworkUrl: meta.coverPath ? `/art/${basename(meta.coverPath)}` : null,
        durationMs: meta.durationMs,
        // Queued once it has a cover and its loudness is known (see process).
        status: 'pending',
        addedAt: Date.now(),
      });
      return item;
    } catch (err) {
      await rm(path, { force: true });
      if (err instanceof NotAudioError) throw new UserError(err.message);
      throw err;
    }
  }

  private async addProviderTrack(
    user: User,
    provider: 'spotify' | 'tidal',
    trackId: string,
    url: string,
    settings: Settings,
  ): Promise<AddResult> {
    const sourceRef = `${provider}:track:${trackId}`;
    const dup = this.handleDuplicate(user, sourceRef);
    if (dup) return dup;

    const meta = provider === 'spotify' ? await spotifyMetadata(trackId) : await tidalMetadata(trackId);
    if (!meta) throw new UserError(`Could not find that song on ${provider === 'spotify' ? 'Spotify' : 'TIDAL'}.`);
    this.assertDuration(meta.durationMs, settings);
    return this.addNative(user, provider, { sourceRef, url, playRef: trackId }, meta, settings);
  }

  /**
   * Adds a Spotify/TIDAL/Roon song: ready if it can play as it is, otherwise it waits while that's
   * checked again, then is found on YouTube (see recheckNative).
   */
  private async addNative(
    user: User,
    kind: NativeKind,
    ids: { sourceRef: string; url: string | null; playRef: string },
    meta: TrackMetadata,
    settings: Settings,
  ): Promise<AddResult> {
    let check = await this.checkNative(kind, meta);
    if (check !== true && !settings.youtubeFallback) {
      // Without YouTube there's nothing to wait for in the background: ask again right away.
      for (const pause of this.nativeRetryMs) {
        await sleep(pause);
        if ((check = await this.checkNative(kind, meta)) === true) break;
      }
      if (check !== true) throw new UserError(check);
    }
    const native = check === true;
    const base: NewQueueItem = {
      userId: user.id,
      sourceKind: kind,
      sourceRef: ids.sourceRef,
      url: ids.url,
      playKind: kind,
      playRef: ids.playRef,
      filePath: null,
      title: meta.title,
      artist: meta.artist,
      artworkUrl: meta.artworkUrl,
      durationMs: meta.durationMs,
      status: native ? 'queued' : 'pending',
      fallback: null,
      addedAt: Date.now(),
    };
    return this.insertChecked(user, settings, base);
  }

  private async addYtDlp(user: User, url: string, settings: Settings, list: boolean, sites: Sites): Promise<AddResult | Listed> {
    // yt-dlp fetches any page it's given, so a link to the local network would make the laptop open it.
    await assertPublicLink(url);
    let info;
    try {
      info = await this.ytdlp.resolve(url, sites);
    } catch (err) {
      if (err instanceof YtDlpError) throw new UserError(err.message);
      throw err;
    }
    if ('playlist' in info) {
      if (!list) throw new UserError('That’s a playlist, not a song. Share a single song instead.');
      return { collection: this.collectionView(user, 'ytdlp', info.playlist, settings) };
    }
    if (info.isLive) throw new UserError('Live streams are not supported.');
    if (info.previewOnly) throw new UserError(PREVIEW_ONLY);
    this.assertDuration(info.durationMs, settings);
    const dup = this.handleDuplicate(user, info.sourceRef);
    if (dup) return dup;

    return this.insertChecked(user, settings, {
      userId: user.id,
      sourceKind: 'ytdlp',
      sourceRef: info.sourceRef,
      url: info.webpageUrl,
      playKind: 'file',
      playRef: null,
      filePath: null,
      title: info.title,
      artist: info.artist,
      artworkUrl: info.artworkUrl,
      durationMs: info.durationMs,
      status: 'pending',
      addedAt: Date.now(),
      sites,
    });
  }

  private async addDirect(user: User, url: string, settings: Settings): Promise<AddResult> {
    await assertPublicLink(url);
    const dup = this.handleDuplicate(user, url);
    if (dup) return dup;
    const name = decodeLinkPart(new URL(url).pathname.split('/').pop() || 'audio');
    const { title, artist } = titleFromFilename(name);
    return this.insertChecked(user, settings, {
      userId: user.id,
      sourceKind: 'direct',
      sourceRef: url,
      url,
      playKind: 'file',
      playRef: null,
      filePath: null,
      title,
      artist,
      artworkUrl: null,
      durationMs: null,
      status: 'pending',
      addedAt: Date.now(),
    });
  }

  /**
   * Adds a new song. The checks made before any waiting are made again right before, with no
   * waiting in between: a request for the same song, or more of the guest's own, may have been
   * added meanwhile.
   */
  private insertChecked(user: User, settings: Settings, newItem: NewQueueItem): AddResult {
    this.assertQuota(user, settings);
    const dup = this.handleDuplicate(user, newItem.sourceRef);
    if (dup) return dup;
    const item = this.store.insertItem(newItem);
    if (item.status === 'pending') this.startJob(item);
    this.changed();
    return { item, duplicate: false, voted: false };
  }

  private handleDuplicate(user: User, sourceRef: string): AddResult | null {
    const existing = this.store.findActiveBySourceRef(sourceRef);
    if (!existing) return null;
    const voted = existing.userId !== user.id && existing.status !== 'playing';
    if (voted) {
      this.store.setVote('votes', existing.id, user.id, true);
      this.changed();
    }
    return { item: existing, duplicate: true, voted };
  }

  private assertQuota(user: User, settings: Settings): void {
    if (this.store.countActiveForUser(user.id) >= settings.maxQueuedPerUser) {
      throw new UserError(
        `You already have ${settings.maxQueuedPerUser} song${settings.maxQueuedPerUser === 1 ? '' : 's'} in the queue. Wait until one plays.`,
      );
    }
  }

  private assertDuration(durationMs: number | null, settings: Settings): void {
    if (durationMs !== null && durationMs > settings.maxDurationMin * 60_000) {
      throw new UserError(`That's too long (max ${settings.maxDurationMin} minutes).`);
    }
  }

  // ---------- voting & removal ----------

  vote(user: User, itemId: number, on: boolean): void {
    const item = this.store.getItem(itemId);
    if (!item || (item.status !== 'queued' && item.status !== 'pending')) {
      throw new UserError('That song is no longer in the queue.', 404);
    }
    if (item.userId === user.id) throw new UserError("You can't vote for your own song.");
    this.store.setVote('votes', itemId, user.id, on);
    this.changed();
  }

  /** Marks a waiting item removed. Returns the item (caller handles the playing case). */
  remove(itemId: number): QueueItem {
    const item = this.store.getItem(itemId);
    if (!item) throw new UserError('No such song.', 404);
    if (item.status === 'queued' || item.status === 'pending' || item.status === 'failed') {
      const updated = this.store.updateItem(itemId, { status: 'removed', endedAt: Date.now() });
      this.changed();
      return updated;
    }
    return item;
  }

  // ---------- playback failure handling ----------

  /**
   * Called by the controller when an item could not be played. Spotify/TIDAL items fall back
   * to a YouTube match (if enabled); everything else is marked failed.
   */
  handlePlayFailure(item: QueueItem, error: Error): void {
    const settings = this.store.getSettings();
    if ((item.playKind === 'tidal' || item.playKind === 'spotify' || item.playKind === 'roon') && !item.fallback && settings.youtubeFallback) {
      this.log.warn({ itemId: item.id, err: error.message }, 'native playback failed, falling back to YouTube');
      const updated = this.store.updateItem(item.id, {
        status: 'pending',
        playKind: 'file',
        fallback: 'youtube',
        startedAt: null,
        error: null,
      });
      this.startJob(updated);
    } else {
      // It never played, so it doesn't count as the guest's song playing (see lastPlayedAtByUser).
      this.store.updateItem(item.id, { status: 'failed', error: error.message, endedAt: Date.now(), startedAt: null });
    }
    this.changed();
  }

  // ---------- background jobs ----------

  private checkNative(kind: NativeKind, meta: TrackMetadata): Promise<true | string> {
    return this.nativeCheck
      ? this.nativeCheck(kind, meta)
      : Promise.resolve(this.sources.isOk(kind) || `${NATIVE_NAMES[kind]} playback isn't available right now.`);
  }

  /**
   * A Spotify/TIDAL/Roon song that couldn't play as it is when added: asks again a few times,
   * then finds it on YouTube instead. Returns true when there's nothing left to prepare.
   */
  private async recheckNative(itemId: number): Promise<boolean> {
    const item = this.store.getItem(itemId);
    const kinds: readonly SourceKind[] = ['spotify', 'tidal', 'roon'];
    if (!item || item.status !== 'pending' || item.fallback || !kinds.includes(item.sourceKind)) {
      return false;
    }
    const provider = item.sourceKind as NativeKind;
    const meta = { title: item.title, artist: item.artist, artworkUrl: item.artworkUrl, durationMs: item.durationMs };
    const stillWaiting = () => this.store.getItem(itemId)?.status === 'pending';
    let check: true | string = 'Not checked yet.';
    for (const pause of this.nativeRetryMs) {
      await sleep(pause);
      if (!stillWaiting()) return true;
      check = await this.checkNative(provider, meta);
      if (check === true) {
        if (!stillWaiting()) return true;
        this.log.info({ itemId, title: item.title }, 'found for playing as it is, on a retry');
        this.store.updateItem(itemId, { status: 'queued' });
        return true;
      }
    }
    if (!stillWaiting()) return true;
    if (!this.store.getSettings().youtubeFallback) throw new UserError(check);
    this.log.info({ itemId, title: item.title, reason: check }, 'finding it on YouTube instead');
    this.store.updateItem(itemId, { playKind: 'file', fallback: 'youtube' });
    this.changed();
    return false;
  }

  private startJob(item: QueueItem): void {
    if (this.inFlight.has(item.id)) return;
    this.inFlight.add(item.id);
    // Rechecks happen before taking a download slot, so they don't hold up downloads. Uploads have
    // nothing to download, so they don't wait for one.
    void this.recheckNative(item.id)
      .then((done) => (done ? undefined : item.sourceKind === 'upload' ? this.process(item.id) : this.downloads.use(() => this.process(item.id))))
      .catch((err: Error) => {
        const message =
          err instanceof UserError || err instanceof YtDlpError || err instanceof DownloadError || err instanceof NotAudioError
            ? err.message
            : 'Could not prepare this song.';
        this.log.warn({ itemId: item.id, err: err.message }, 'preparing item failed');
        const current = this.store.getItem(item.id);
        if (current?.status === 'pending') {
          this.store.updateItem(item.id, { status: 'failed', error: message, endedAt: Date.now() });
        }
      })
      .finally(() => {
        this.inFlight.delete(item.id);
        this.changed();
      });
  }

  private async process(itemId: number): Promise<void> {
    const item = this.store.getItem(itemId);
    if (!item || item.status !== 'pending') return;
    const settings = this.store.getSettings();
    const outBase = join(this.config.mediaDir, `item-${item.id}`);
    const patch: Partial<QueueItem> = {};
    let filePath: string;

    if (item.fallback === 'youtube') {
      const target = { title: item.title, artist: item.artist, durationMs: item.durationMs };
      const results = await this.ytdlp.search(searchQuery(target));
      const best = pickBestMatch(target, results);
      if (!best) throw new UserError('No YouTube match found for this song.');
      this.log.info({ itemId, match: best.title, channel: best.channel }, 'YouTube match');
      filePath = await this.ytdlp.download(best.url, outBase, 'known');
      patch.durationMs = item.durationMs ?? best.durationMs;
    } else if (item.sourceKind === 'ytdlp') {
      filePath = await this.ytdlp.download(item.url!, outBase, item.sites);
    } else if (item.sourceKind === 'upload') {
      if (!item.filePath) throw new Error('The upload has no file');
      filePath = item.filePath;
    } else if (item.sourceKind === 'direct') {
      const ext = extname(new URL(item.url!).pathname).toLowerCase() || '.audio';
      filePath = `${outBase}${ext}`;
      await downloadAudioFile(item.url!, filePath, settings.maxUploadMb * 1_000_000);
      const meta = await readFileMetadata(filePath, this.config.mediaDir).catch(async (err) => {
        await rm(filePath, { force: true });
        throw err;
      });
      if (meta.durationMs !== null && meta.durationMs > settings.maxDurationMin * 60_000) {
        await rm(filePath, { force: true });
        throw new UserError(`That's too long (max ${settings.maxDurationMin} minutes).`);
      }
      if (meta.title) patch.title = meta.title;
      if (meta.artist) patch.artist = meta.artist;
      patch.durationMs = meta.durationMs;
      if (meta.coverPath) patch.artworkUrl = `/art/${basename(meta.coverPath)}`;
    } else {
      throw new Error(`Nothing to prepare for ${item.sourceKind}`);
    }

    // Files from people come without artwork more often than not.
    const wantsCover = (item.sourceKind === 'upload' || item.sourceKind === 'direct') && !(patch.artworkUrl ?? item.artworkUrl);
    const song = { title: patch.title ?? item.title, artist: patch.artist ?? item.artist, durationMs: patch.durationMs ?? item.durationMs };
    const [cover, gainDb] = await Promise.all([
      wantsCover && this.covers ? this.covers.forFile(filePath, { ...song, sourceRef: item.sourceRef }) : null,
      item.gainDb ?? this.gains?.ofFile(filePath) ?? null,
    ]);
    if (cover) patch.artworkUrl = cover;
    if (gainDb !== null) patch.gainDb = gainDb;

    // The item may have been removed while it was prepared.
    const fresh = this.store.getItem(itemId);
    if (fresh?.status !== 'pending') {
      if (item.sourceKind === 'upload') {
        // Its file stays in the history, so it can be added again; its cover and loudness go with it.
        if (fresh) this.store.updateItem(itemId, patch);
      } else {
        await rm(filePath, { force: true });
        if (patch.artworkUrl?.startsWith('/art/')) await rm(join(this.config.mediaDir, basename(patch.artworkUrl)), { force: true });
      }
      return;
    }
    this.store.updateItem(itemId, { ...patch, filePath, playKind: 'file', status: 'queued' });
  }

  /**
   * Deletes downloaded/uploaded files of songs that finished more than `ageMs` ago. While songs
   * from earlier fill silence, files of songs that played are kept for that.
   */
  async cleanupFiles(ageMs = 60 * 60_000): Promise<void> {
    const keepPlayed = this.store.getSettings().fillWithPastSongs;
    for (const item of this.store.finishedItemsWithFiles(Date.now() - ageMs)) {
      if (keepPlayed && item.status === 'played') continue;
      const localArt = await this.deleteFiles(item);
      this.store.updateItem(item.id, { filePath: null, ...(localArt ? { artworkUrl: null } : {}) });
    }
  }

  /**
   * Forgets the songs that are done (played, skipped, failed or removed), or only the plays of one
   * song (its sourceRef), and deletes their files. Songs playing, waiting or downloading stay.
   * Returns how many were forgotten.
   */
  async eraseHistory(song?: string): Promise<number> {
    const items = this.store.deleteFinishedItems(song);
    for (const item of items) await this.deleteFiles(item);
    this.changed();
    return items.length;
  }

  /** Deletes an item's downloaded or uploaded file and its artwork; true if it had artwork here. */
  private async deleteFiles(item: QueueItem): Promise<boolean> {
    if (item.filePath) await rm(item.filePath, { force: true });
    const localArt = item.artworkUrl?.startsWith('/art/') ?? false;
    if (localArt) await rm(join(this.config.mediaDir, basename(item.artworkUrl!)), { force: true });
    return localArt;
  }

  private changed(): void {
    this.emit('changed');
  }
}

/** Why a song of this length can't be added, if it can't. */
function tooLong(durationMs: number | null, settings: Settings): string | null {
  return durationMs !== null && durationMs > settings.maxDurationMin * 60_000 ? `Longer than ${settings.maxDurationMin} minutes` : null;
}

/** Refuses links to the laptop itself or the local network. */
async function assertPublicLink(url: string): Promise<void> {
  try {
    await assertPublicHost(new URL(url));
  } catch (err) {
    throw new UserError((err as Error).message);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
