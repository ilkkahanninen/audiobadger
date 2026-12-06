import { EventEmitter } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import RoonApi from 'node-roon-api';
import RoonApiBrowse from 'node-roon-api-browse';
import RoonApiImage from 'node-roon-api-image';
import RoonApiTransport from 'node-roon-api-transport';
import { stripMarkup, type RoonTrack } from './match.ts';

export type RoonZoneState = 'playing' | 'paused' | 'loading' | 'stopped';

export interface RoonZone {
  id: string;
  name: string;
  state: RoonZoneState;
  nowPlaying: { title: string; artist: string; positionMs: number | null; lengthMs: number | null } | null;
  settings: { loop: 'loop' | 'loop_one' | 'disabled'; shuffle: boolean; autoRadio: boolean };
  /** The first output's volume; null if it can't be changed. */
  volume: { outputId: string; min: number; max: number; step: number; value: number } | null;
}

/** Where to search: Roon's whole catalog (library and linked services like TIDAL), or the library only. */
export type RoonScope = 'catalog' | 'library';

/** What the Roon player needs from a Roon Core; the Core connection, or a fake in tests. */
/** `changed`: pairing or the list of zones changed. `zone`: a zone's state, song, position or volume changed. */
export interface RoonClient extends EventEmitter<{ changed: []; zone: [RoonZone] }> {
  readonly paired: boolean;
  readonly coreName: string | null;
  readonly coreVersion: string | null;
  zones(): RoonZone[];
  zone(id: string): RoonZone | undefined;
  searchTracks(query: string, scope: RoonScope): Promise<RoonTrack[]>;
  /** Artwork for a search result's `imageKey`, about 300 px; null if the Core has none. */
  image(key: string): Promise<{ contentType: string; data: Buffer } | null>;
  /** Searches, lets `choose` pick a track, and plays it now in the zone, replacing the zone's queue. */
  playTrack(zoneId: string, query: string, scope: RoonScope, choose: (tracks: RoonTrack[]) => RoonTrack | null): Promise<RoonTrack | null>;
  control(zoneId: string, control: 'play' | 'pause'): Promise<void>;
  changeSettings(zoneId: string, settings: { loop?: 'loop' | 'loop_one' | 'disabled'; auto_radio?: boolean }): Promise<void>;
  setVolume(outputId: string, value: number): Promise<void>;
}

interface Logger {
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
}

type Browse = RoonApiBrowse.Service;
type Item = RoonApiBrowse.Item & { item_key: string };
const SESSION = 'audiobadger';

/**
 * The connection to a Roon Core, as a Roon extension. Finds the Core on the network; the host
 * enables "AudioBadger" once in Roon (Settings → Extensions), and the pairing is kept in
 * `statePath`. Roon's browse menus are a single cursor per session, so searches run one at a time.
 */
export class RoonConnection extends EventEmitter<{ changed: []; zone: [RoonZone] }> implements RoonClient {
  private api: RoonApi | null = null;
  private core: RoonApi.Core | null = null;
  private readonly zoneMap = new Map<string, RoonZone>();
  private lock: Promise<unknown> = Promise.resolve();
  private discovering = false;

  constructor(
    private readonly statePath: string,
    private readonly version: string,
    private readonly log: Logger,
  ) {
    super();
  }

  get paired(): boolean {
    return this.core !== null;
  }

  get coreName(): string | null {
    return this.core?.display_name ?? null;
  }

  get coreVersion(): string | null {
    return this.core?.display_version ?? null;
  }

  /** Starts looking for the Core and stays connected. Safe to call again. */
  start(): void {
    if (this.discovering) return;
    this.discovering = true;
    if (!this.api) {
      this.api = new RoonApi({
        // From when the app was called Badger Audio. A new id would need enabling in Roon again.
        extension_id: 'com.badgeraudio.jukebox',
        display_name: 'AudioBadger',
        display_version: this.version,
        publisher: 'AudioBadger',
        email: '',
        log_level: 'none',
        get_persisted_state: () => this.readState(),
        set_persisted_state: (state) => writeFileSync(this.statePath, JSON.stringify(state)),
        core_paired: (core) => this.onPaired(core),
        core_unpaired: (core) => this.onUnpaired(core),
      });
      // Images are optional, so a Core without them (or an older pairing) still works.
      this.api.init_services({ required_services: [RoonApiTransport, RoonApiBrowse], optional_services: [RoonApiImage] });
    }
    this.log.info('Looking for Roon');
    this.api.start_discovery();
  }

  /** Disconnects, when Roon is turned off. */
  stop(): void {
    if (!this.discovering || !this.api) return;
    this.discovering = false;
    this.api.stop_discovery();
    this.api.disconnect_all();
    this.onUnpaired(this.core);
  }

  zones(): RoonZone[] {
    return [...this.zoneMap.values()];
  }

  zone(id: string): RoonZone | undefined {
    return this.zoneMap.get(id);
  }

  searchTracks(query: string, scope: RoonScope): Promise<RoonTrack[]> {
    return this.exclusive(async (browse) => (await this.findTracks(browse, query, scope, undefined)).map(toTrack));
  }

  image(key: string): Promise<{ contentType: string; data: Buffer } | null> {
    const images = this.core?.services.RoonApiImage;
    if (!images) return Promise.resolve(null);
    return new Promise((resolve) =>
      images.get_image(key, { scale: 'fit', width: 300, height: 300, format: 'image/jpeg' }, (err, contentType, data) =>
        resolve(err ? null : { contentType, data }),
      ),
    );
  }

  playTrack(zoneId: string, query: string, scope: RoonScope, choose: (tracks: RoonTrack[]) => RoonTrack | null): Promise<RoonTrack | null> {
    return this.exclusive(async (browse) => {
      const items = await this.findTracks(browse, query, scope, zoneId);
      const tracks = items.map(toTrack);
      const chosen = choose(tracks);
      if (!chosen) return null;
      await this.playNow(browse, items[tracks.indexOf(chosen)]!, scope, zoneId);
      return chosen;
    });
  }

  control(zoneId: string, control: 'play' | 'pause'): Promise<void> {
    return this.call((t, cb) => t.control(zoneId, control, cb));
  }

  changeSettings(zoneId: string, settings: { loop?: 'loop' | 'loop_one' | 'disabled'; auto_radio?: boolean }): Promise<void> {
    return this.call((t, cb) => t.change_settings(zoneId, settings, cb));
  }

  setVolume(outputId: string, value: number): Promise<void> {
    return this.call((t, cb) => t.change_volume(outputId, 'absolute', value, cb));
  }

  // ---------- internals ----------

  private onPaired(core: RoonApi.Core): void {
    this.core = core;
    this.zoneMap.clear();
    this.log.info(`Connected to Roon (${core.display_name})`);
    core.services.RoonApiTransport.subscribe_zones((response, msg) => {
      if (this.core !== core) return;
      if (response === 'Subscribed') {
        for (const z of msg.zones ?? []) this.zoneMap.set(z.zone_id, toZone(z));
        this.emit('changed');
      } else if (response === 'Changed') {
        // `changed` is for the list of zones; `zone` for what happens in one.
        let listChanged = false;
        for (const id of msg.zones_removed ?? []) listChanged = this.zoneMap.delete(id) || listChanged;
        for (const z of [...(msg.zones_added ?? []), ...(msg.zones_changed ?? [])]) {
          const zone = toZone(z);
          if (this.zoneMap.get(zone.id)?.name !== zone.name) listChanged = true;
          this.zoneMap.set(zone.id, zone);
          this.emit('zone', zone);
        }
        for (const s of msg.zones_seek_changed ?? []) {
          const zone = this.zoneMap.get(s.zone_id);
          if (!zone?.nowPlaying) continue;
          zone.nowPlaying = { ...zone.nowPlaying, positionMs: seconds(s.seek_position) };
          this.emit('zone', zone);
        }
        if (listChanged) this.emit('changed');
      }
    });
    this.emit('changed');
  }

  private onUnpaired(core: RoonApi.Core | null): void {
    if (!core || this.core !== core) return;
    this.log.warn(`Lost the connection to Roon (${core.display_name})`);
    this.core = null;
    this.zoneMap.clear();
    this.emit('changed');
  }

  private readState(): Record<string, unknown> {
    try {
      return JSON.parse(readFileSync(this.statePath, 'utf8')) as Record<string, unknown>;
    } catch {
      return {};
    }
  }

  /** Runs browse work one at a time: each session has a single position in Roon's menus. */
  private exclusive<T>(fn: (browse: Browse) => Promise<T>): Promise<T> {
    const run = this.lock.then(() => {
      if (!this.core) throw new Error('Not connected to Roon.');
      return fn(this.core.services.RoonApiBrowse);
    });
    this.lock = run.catch(() => {});
    return run;
  }

  private call(fn: (t: RoonApiTransport.Service, cb: (err: RoonApiTransport.Result) => void) => void): Promise<void> {
    const core = this.core;
    if (!core) return Promise.reject(new Error('Not connected to Roon.'));
    return new Promise((resolve, reject) =>
      fn(core.services.RoonApiTransport, (err) => (err ? reject(new Error(`Roon: ${err}`)) : resolve())),
    );
  }

  /**
   * The "Tracks" results of a search. The library's search is under Library in Roon's menus; the
   * catalog search also covers services linked to Roon, like TIDAL. Roon's menus are in English here.
   */
  private async findTracks(browse: Browse, query: string, scope: RoonScope, zoneId: string | undefined): Promise<Item[]> {
    const opts = { hierarchy: scope === 'library' ? 'browse' : 'search', multi_session_key: SESSION, zone_or_output_id: zoneId };
    let results: Item[];
    if (scope === 'library') {
      const root = await list(browse, { ...opts, pop_all: true });
      const library = root.find((i) => i.title === 'Library');
      if (!library) throw new Error('Roon’s Library menu was not found.');
      const menu = await list(browse, { ...opts, item_key: library.item_key });
      const search = menu.find((i) => i.input_prompt);
      if (!search) throw new Error('Roon’s library search was not found.');
      results = await list(browse, { ...opts, item_key: search.item_key, input: query });
    } else {
      results = await list(browse, { ...opts, pop_all: true, input: query });
    }
    const tracks = results.find((i) => i.hint === 'list' && i.title === 'Tracks');
    return tracks ? (await list(browse, { ...opts, item_key: tracks.item_key })).filter((i) => i.hint === 'action_list') : [];
  }

  /** Opens the track's actions (sometimes one level down) and runs "Play Now". */
  private async playNow(browse: Browse, track: Item, scope: RoonScope, zoneId: string): Promise<void> {
    const opts = { hierarchy: scope === 'library' ? 'browse' : 'search', multi_session_key: SESSION, zone_or_output_id: zoneId };
    let key = track.item_key;
    for (let depth = 0; depth < 3; depth++) {
      const items = await list(browse, { ...opts, item_key: key });
      const play = items.find((i) => i.hint === 'action' && i.title === 'Play Now') ?? items.find((i) => i.hint === 'action');
      if (play) {
        const result = await call<RoonApiBrowse.BrowseResult>((cb) => browse.browse({ ...opts, item_key: play.item_key }, cb));
        if (result.action === 'message' && result.is_error) throw new Error(`Roon: ${result.message}`);
        return;
      }
      const next = items.find((i) => i.hint === 'action_list');
      if (!next) break;
      key = next.item_key;
    }
    throw new Error('Roon offered no way to play this track.');
  }
}

async function list(browse: Browse, opts: RoonApiBrowse.BrowseOptions): Promise<Item[]> {
  const result = await call<RoonApiBrowse.BrowseResult>((cb) => browse.browse(opts, cb));
  if (result.action !== 'list') return [];
  const loaded = await call<RoonApiBrowse.LoadResult>((cb) =>
    browse.load({ hierarchy: opts.hierarchy, multi_session_key: opts.multi_session_key, count: 100 }, cb),
  );
  return loaded.items.filter((i): i is Item => typeof i.item_key === 'string');
}

function call<T>(fn: (cb: (err: false | string, body: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => fn((err, body) => (err ? reject(new Error(`Roon: ${err}`)) : resolve(body))));
}

function toTrack(item: Item): RoonTrack {
  return { title: item.title, subtitle: stripMarkup(item.subtitle ?? ''), imageKey: item.image_key ?? null };
}

const seconds = (s: number | null | undefined) => (typeof s === 'number' ? s * 1000 : null);

function toZone(z: RoonApiTransport.Zone): RoonZone {
  const np = z.now_playing;
  const lines = np?.three_line ?? np?.two_line ?? np?.one_line;
  const output = z.outputs.find((o) => o.volume && o.volume.max > o.volume.min);
  const v = output?.volume;
  return {
    id: z.zone_id,
    name: z.display_name,
    state: z.state,
    nowPlaying:
      np && lines
        ? {
            title: lines.line1,
            artist: stripMarkup((lines as { line2?: string }).line2 ?? ''),
            positionMs: seconds(np.seek_position),
            lengthMs: seconds(np.length),
          }
        : null,
    settings: {
      loop: z.settings?.loop ?? 'disabled',
      shuffle: z.settings?.shuffle ?? false,
      autoRadio: z.settings?.auto_radio ?? false,
    },
    volume: output && v ? { outputId: output.output_id, min: v.min, max: v.max, step: v.step || 1, value: v.value } : null,
  };
}
