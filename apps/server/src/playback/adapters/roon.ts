import { EventEmitter } from 'node:events';
import type { Settings, SourceHealth } from '@badger/shared';
import type { QueueItem } from '../../db/store.ts';
import type { RoonClient, RoonZone } from '../../roon/connection.ts';
import type { CopyProgress, LibraryStatus, LibraryTrack } from '../../roon/library.ts';
import { normalize, pickTrack, primaryArtist, searchTitle, type RoonTarget, type RoonTrack } from '../../roon/match.ts';
import { EndDetector, type EndDetectorOptions, type PolledState } from '../end-detector.ts';
import { AdapterUnavailableError, type AdapterEvents, type PlayerAdapter } from './types.ts';

/** What the Roon player needs from the library folder (see roon/library.ts). */
export interface RoonLibraryLike {
  readonly status: LibraryStatus;
  readonly root: string | null;
  check(): Promise<LibraryStatus>;
  ensure(item: QueueItem): Promise<LibraryTrack>;
  copyProgress(item: QueueItem): CopyProgress | null;
}

export interface RoonTiming {
  /** Send "Play Now" again if the song hasn't started by then, and tell the host what's going on.
   * A device waking from standby can take 20 seconds, and the first command can get stuck. */
  resendAfterMs: number;
  /** How long a copied file may take to show up in Roon's library. */
  findTimeoutMs: number;
  /** Pauses before searching the catalog again: Roon sometimes answers before its TIDAL results are in. */
  catalogRetryMs: number[];
  /** How often a copy's progress is shown while a song waits for it. */
  copyStatusMs: number;
  tickMs: number;
  /** After pause/resume, zone updates that still show the old state are ignored this long. */
  settleMs: number;
  end: EndDetectorOptions;
}

export const ROON_TIMING: RoonTiming = {
  resendAfterMs: 6_000,
  findTimeoutMs: 45_000,
  catalogRetryMs: [1_500, 3_000],
  copyStatusMs: 1_000,
  tickMs: 500,
  settleMs: 3_000,
  // Roon's queue holds only our song (Play Now replaces the queue) and Roon Radio is off, so the
  // song plays to its real end and the zone stops. Positions come in whole seconds.
  end: { nearEndMs: 0, endedSlackMs: 2_500, startTimeoutMs: 60_000 },
};

const OURS = 'ours';

interface Session {
  itemId: number;
  zoneId: string;
  /** The track's title as Roon shows it while it plays. */
  title: string;
  /** Sends "Play Now" again. */
  replay: () => Promise<unknown>;
  detector: EndDetector;
  sentAt: number;
  /** "Play Now" was sent again and the host was told the zone is slow to start. */
  resent: boolean;
  lengthMs: number | null;
  /** Set by our own pause/resume until the zone reports it. */
  expect: { playing: boolean; until: number } | null;
  starting: { resolve: () => void; reject: (err: Error) => void } | null;
  timer: NodeJS.Timeout | null;
}

/**
 * Plays songs in a Roon zone. Spotify and TIDAL links play the matching track from Roon's
 * catalog (its library and linked services like TIDAL). Uploads and downloads are copied into
 * Roon's watched folder first and play from its library.
 *
 * While playing, Roon Radio and repeat are off for the zone; they're put back when AudioBadger
 * lets go of the zone.
 */
export class RoonAdapter extends EventEmitter<AdapterEvents> implements PlayerAdapter {
  readonly kind = 'roon' as const;
  private session: Session | null = null;
  /** Zone settings we changed, to put back later. */
  private readonly changedSettings = new Map<string, { loop: 'loop' | 'loop_one' | 'disabled'; auto_radio: boolean }>();

  constructor(
    private readonly client: RoonClient,
    private readonly library: RoonLibraryLike,
    private readonly settings: () => Pick<Settings, 'roonEnabled' | 'roonZoneId'>,
    private readonly timing: RoonTiming = ROON_TIMING,
  ) {
    super();
    client.on('zone', (zone) => {
      const s = this.session;
      if (s && zone.id === s.zoneId) this.feed(s, zone);
    });
  }

  /** Roon is on, connected and its zone is there, so songs play through it. */
  get active(): boolean {
    const s = this.settings();
    return s.roonEnabled && this.client.paired && this.client.zone(s.roonZoneId) !== undefined;
  }

  /** A song is starting or playing through Roon. */
  get busy(): boolean {
    return this.session !== null;
  }

  async health(): Promise<SourceHealth> {
    const s = this.settings();
    const base = { id: 'roon' as const, label: 'Roon', incognito: 'off' as const };
    if (!s.roonEnabled) return { ...base, ok: false, disabled: true, detail: 'Turned off in settings.' };
    if (!this.client.paired) {
      return {
        ...base,
        ok: false,
        detail: 'Looking for Roon on the network. The first time, enable “AudioBadger” in Roon’s Settings → Extensions.',
      };
    }
    const version = this.client.coreVersion ?? undefined;
    const core = this.client.coreName ?? 'Roon';
    if (!s.roonZoneId) return { ...base, ok: false, version, detail: `Connected to ${core}. Pick a zone in Settings.` };
    const zone = this.client.zone(s.roonZoneId);
    if (!zone) {
      return {
        ...base,
        ok: false,
        version,
        detail: `Connected to ${core}, but the zone isn’t available. Check that its device is on, or pick another zone in Settings.`,
      };
    }
    const library = await this.library.check();
    const files =
      library === 'ok'
        ? 'Uploads and YouTube songs are added to Roon’s library.'
        : library === 'unreachable'
          ? `Roon’s folder (${this.library.root}) can’t be reached, so uploads and YouTube songs play on this Mac.`
          : 'Uploads and YouTube songs play on this Mac until Roon’s folder is set in Settings.';
    return { ...base, ok: true, version, detail: `Plays in ${zone.name} (${core}). ${files}` };
  }

  /**
   * Looks for a Spotify, TIDAL or Roon song in Roon's catalog, when it's added: the match, if any,
   * with what was searched for and what Roon returned, to tell a slow search from a real mismatch.
   */
  async find(target: RoonTarget): Promise<{ query: string; match: RoonTrack | null; tracks: RoonTrack[] }> {
    let last = { query: '', match: null as RoonTrack | null, tracks: [] as RoonTrack[] };
    for (const query of catalogQueries(target)) {
      const tracks = await this.client.searchTracks(query, 'catalog');
      last = { query, match: pickTrack(target, tracks), tracks };
      if (last.match) break;
    }
    return last;
  }

  /** Songs in Roon's catalog (its library and linked services like TIDAL) matching a guest's search. */
  async search(query: string, limit = 12): Promise<RoonTrack[]> {
    return (await this.client.searchTracks(query, 'catalog')).slice(0, limit);
  }

  /** Artwork of a search result. */
  image(key: string): Promise<{ contentType: string; data: Buffer } | null> {
    return this.client.image(key);
  }

  async play(item: QueueItem): Promise<void> {
    const settings = this.settings();
    if (!settings.roonEnabled || !this.client.paired) throw new AdapterUnavailableError('Not connected to Roon.');
    const zone = this.client.zone(settings.roonZoneId);
    if (!zone) throw new AdapterUnavailableError('The Roon zone isn’t available.');
    this.endSession();

    const session: Session = {
      itemId: item.id,
      zoneId: zone.id,
      title: '',
      replay: async () => {},
      detector: new EndDetector(OURS, Date.now(), this.timing.end),
      sentAt: 0,
      resent: false,
      lengthMs: null,
      expect: null,
      starting: null,
      timer: null,
    };
    this.session = session;
    try {
      await this.prepareZone(zone);
      await this.send(item, session);
      if (session !== this.session) throw new Error('Playback was replaced');
      session.detector = new EndDetector(OURS, Date.now(), this.timing.end);
      session.sentAt = Date.now();
      await new Promise<void>((resolve, reject) => {
        session.starting = { resolve, reject };
        session.timer = setInterval(() => this.tick(session), this.timing.tickMs);
        // The zone may have reported the song before "Play Now" returned.
        const current = this.client.zone(session.zoneId);
        if (current) this.feed(session, current);
      });
    } catch (err) {
      // Also when stopped while starting (skipped, say): a "Play Now" still on its way would start it.
      if (session === this.session || this.session === null) {
        this.endSession();
        // Don't let it start later, on top of whatever plays next.
        await this.client.control(session.zoneId, 'pause').catch(() => {});
      }
      throw err;
    }
  }

  async pause(): Promise<void> {
    await this.setPlaying(false);
  }

  async resume(): Promise<void> {
    await this.setPlaying(true);
  }

  async stop(): Promise<void> {
    const zoneId = this.session?.zoneId ?? this.settings().roonZoneId;
    this.endSession();
    const zone = this.client.zone(zoneId);
    if (zone && (zone.state === 'playing' || zone.state === 'loading')) await this.client.control(zoneId, 'pause');
  }

  async dispose(): Promise<void> {
    this.endSession();
    await this.release();
  }

  /** Puts back Roon Radio and repeat for zones AudioBadger no longer plays in. */
  async release(keepZoneId: string | null = null): Promise<void> {
    if (!this.client.paired) return;
    for (const [zoneId, original] of this.changedSettings) {
      if (zoneId === keepZoneId || zoneId === this.session?.zoneId) continue;
      this.changedSettings.delete(zoneId);
      await this.client.changeSettings(zoneId, original).catch(() => {});
    }
  }

  /** The zone's volume as 0–100, or null if it can't be changed. */
  volume(): number | null {
    const v = this.client.zone(this.settings().roonZoneId)?.volume;
    if (!v) return null;
    return Math.round(((v.value - v.min) / (v.max - v.min)) * 100);
  }

  async setVolume(percent: number): Promise<void> {
    const v = this.client.zone(this.settings().roonZoneId)?.volume;
    if (!v) return;
    const raw = v.min + (Math.max(0, Math.min(100, percent)) / 100) * (v.max - v.min);
    await this.client.setVolume(v.outputId, Math.min(v.max, Math.max(v.min, Math.round(raw / v.step) * v.step)));
  }

  // ---------- internals ----------

  /** Roon Radio would start something after our song, and repeat would play it again. */
  private async prepareZone(zone: RoonZone): Promise<void> {
    const { autoRadio, loop } = zone.settings;
    if (!autoRadio && loop === 'disabled') return;
    if (!this.changedSettings.has(zone.id)) this.changedSettings.set(zone.id, { loop, auto_radio: autoRadio });
    await this.client.changeSettings(zone.id, { auto_radio: false, loop: 'disabled' });
  }

  /** Finds the song in Roon and sends "Play Now". */
  private async send(item: QueueItem, session: Session): Promise<void> {
    let play: () => Promise<RoonTrack | null>;
    let chosen: RoonTrack | null;
    if (item.playKind === 'file') {
      const status = (message: string | null) => {
        if (session === this.session) this.emit('status', { itemId: item.id, message });
      };
      // Long songs take a while to copy over the network: show how far along it is.
      const showCopy = () => status(copyStatus(this.library.copyProgress(item)));
      showCopy();
      const timer = setInterval(showCopy, this.timing.copyStatusMs);
      let track: LibraryTrack;
      try {
        track = await this.library.ensure(item);
      } finally {
        clearInterval(timer);
      }
      // Copying can take minutes, and the song may have been skipped meanwhile: don't start it then.
      if (session !== this.session) throw new Error('Playback was replaced');
      const target = { title: track.title, artist: track.artist };
      play = async () =>
        session === this.session ? this.client.playTrack(session.zoneId, track.title, 'library', (tracks) => pickTrack(target, tracks)) : null;
      // Roon adds new files to its library within seconds.
      const deadline = Date.now() + this.timing.findTimeoutMs;
      while (!(chosen = await play())) {
        if (session !== this.session) throw new Error('Playback was replaced');
        if (Date.now() > deadline) throw new Error('Roon didn’t add the song to its library.');
        status('Waiting for Roon to add the song to its library…');
        await sleep(1_000);
      }
      status(null);
    } else {
      const target = { title: item.title, artist: item.artist };
      play = async () => {
        for (const query of catalogQueries(target)) {
          if (session !== this.session) return null;
          const found = await this.client.playTrack(session.zoneId, query, 'catalog', (tracks) => pickTrack(target, tracks));
          if (found) return found;
        }
        return null;
      };
      chosen = await play();
      for (const pause of this.timing.catalogRetryMs) {
        if (chosen) break;
        await sleep(pause);
        if (session !== this.session) throw new Error('Playback was replaced');
        chosen = await play();
      }
      if (!chosen) throw new Error('Roon found no match for this song.');
    }
    session.title = chosen.title;
    session.replay = play;
  }

  private tick(session: Session): void {
    if (session !== this.session) return;
    const zone = this.client.zone(session.zoneId);
    if (!this.client.paired || !zone) {
      this.fail(session, new Error(this.client.paired ? 'The Roon zone went away.' : 'Lost the connection to Roon.'));
      return;
    }
    if (session.starting && !session.resent && Date.now() - session.sentAt > this.timing.resendAfterMs) {
      session.resent = true;
      this.emit('notice', { itemId: session.itemId, message: `Waiting for ${zone.name} to start playing. Roon may be waking it up.` });
      void session.replay().catch(() => {});
    }
    this.feed(session, zone);
  }

  private feed(session: Session, zone: RoonZone): void {
    if (session !== this.session) return;
    const np = zone.nowPlaying;
    const ours = np !== null && normalize(np.title) === normalize(session.title);
    const started = session.detector.hasStarted;
    // Roon briefly shows "loading" while buffering; that isn't a pause.
    const playing = zone.state === 'playing' || (started && zone.state === 'loading');
    if (session.expect) {
      if (playing !== session.expect.playing && Date.now() < session.expect.until) return;
      session.expect = null;
    }
    if (ours && np.lengthMs) session.lengthMs = np.lengthMs;
    const polled: PolledState = {
      trackId: ours ? OURS : (np?.title ?? null),
      playing,
      positionMs: (ours ? np.positionMs : null) ?? 0,
      durationMs: ours ? np.lengthMs : null,
    };
    const verdict = session.detector.update(polled, Date.now());

    if (session.starting) {
      const { resolve, reject } = session.starting;
      if (verdict === 'start-timeout') {
        session.starting = null;
        reject(new Error('Roon didn’t start the song.'));
        return;
      }
      if (!session.detector.hasStarted) return;
      session.starting = null;
      if (session.resent) this.emit('notice', { itemId: session.itemId, message: null });
      resolve();
    }

    switch (verdict) {
      case 'playing':
      case 'paused':
        this.emit('progress', { itemId: session.itemId, positionMs: polled.positionMs, durationMs: session.lengthMs, playing: verdict === 'playing' });
        return;
      case 'end-now':
        // Something else started in the zone (e.g. from the Roon app): stop it.
        this.endSession();
        if (zone.state === 'playing' || zone.state === 'loading') void this.client.control(zone.id, 'pause').catch(() => {});
        this.emit('ended', { itemId: session.itemId });
        return;
      case 'ended':
        this.endSession();
        this.emit('ended', { itemId: session.itemId });
        return;
    }
  }

  private fail(session: Session, error: Error): void {
    if (session.starting) {
      session.starting.reject(error);
      session.starting = null;
      return;
    }
    this.endSession();
    this.emit('error', { itemId: session.itemId, error });
  }

  private async setPlaying(playing: boolean): Promise<void> {
    const session = this.session;
    if (!session) return;
    session.expect = { playing, until: Date.now() + this.timing.settleMs };
    await this.client.control(session.zoneId, playing ? 'play' : 'pause');
  }

  private endSession(): void {
    if (this.session?.timer) clearInterval(this.session.timer);
    this.session = null;
  }
}

/** What guests see while a song waits for its copy into Roon's folder. */
export function copyStatus(progress: CopyProgress | null): string | null {
  if (!progress) return null;
  if (progress.state === 'waiting') return 'Getting the song ready for Roon…';
  if (progress.fraction === null) return 'Copying the song to Roon…';
  return `Copying the song to Roon… ${Math.floor(progress.fraction * 100)}%`;
}

/** Where guests' phones load a Roon search result's artwork from (served by this app). */
export function roonImageUrl(imageKey: string): string {
  return `/api/roon/image/${encodeURIComponent(imageKey)}`;
}

/** "Daft Punk Get Lucky": the first artist and the title without extras. */
export function catalogQuery(target: RoonTarget): string {
  return [target.artist ? primaryArtist(target.artist) : '', searchTitle(target.title)].filter(Boolean).join(' ');
}

/**
 * What to search Roon for, in turn: the first artist and the title, then the title alone. Roon's
 * own artist lines (songs found by searching Roon) can start with a composer, which a search for
 * the song may not find.
 */
export function catalogQueries(target: RoonTarget): string[] {
  return [...new Set([catalogQuery(target), searchTitle(target.title)])];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
