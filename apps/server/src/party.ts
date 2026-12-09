import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type {
  DisplayStateView,
  DisplayStatus,
  RoonView,
  GuestPortStatus,
  HostStateView,
  HostUserView,
  NowPlayingView,
  PartyStateView,
  QueueItemView,
  RelayJoinView,
  RelayStatusView,
  SearchSource,
  Settings,
  UserRole,
  UserView,
} from '@badger/shared';
import { lanAddresses } from './config.ts';
import { FINISHED, type QueueItem, type Store, type User } from './db/store.ts';
import type { PlaybackController } from './playback/controller.ts';
import type { QueueService } from './queue/queue-service.ts';
import { UserError } from './queue/queue-service.ts';
import { predictOrder } from './queue/selector.ts';
import { skipThreshold } from './queue/skip.ts';
import type { SourceMonitor } from './sources.ts';
import { wifiView } from './wifi.ts';

const ACTIVE_WINDOW_MS = 10 * 60_000;
const RECENT_FAILED_MS = 30 * 60_000;
/** "Played earlier" lists the songs of the last day. Older ones are kept, for quiet moments. */
const RECENT_HISTORY_MS = 24 * 60 * 60_000;

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Snapshot shared by all viewers; personalised per user by `forUser`. */
interface BaseState {
  settings: Settings;
  users: Map<number, User>;
  playing: QueueItem | null;
  skipVoters: Set<number>;
  queue: { item: QueueItem; voters: Set<number> }[];
  recent: QueueItem[];
}

/**
 * Facade the HTTP/WS layer talks to: identity, actions, presence, and the views sent to clients.
 */
/** The relay, for guests over the Internet (relay/relay-client.ts). */
export interface RelayPort {
  status(): RelayStatusView;
  join(): Omit<RelayJoinView, 'qrUrl'> | null;
}

const NO_RELAY: RelayPort = {
  status: () => ({ state: 'off', error: null, failedLogins: 0, lockedUntil: null }),
  join: () => null,
};

export class Party extends EventEmitter<{ changed: []; kicked: [number] }> {
  /** userId → number of open guest sockets */
  private readonly online = new Map<number, number>();

  constructor(
    private readonly store: Store,
    readonly queue: QueueService,
    readonly playback: PlaybackController,
    readonly sources: SourceMonitor,
    private readonly guestPort: { status(): GuestPortStatus },
    private readonly relay: RelayPort = NO_RELAY,
  ) {
    super();
    queue.on('changed', () => this.emit('changed'));
    playback.on('changed', () => this.emit('changed'));
    sources.on('changed', () => this.emit('changed'));
  }

  // ---------- identity ----------

  join(nickname: string): { user: User; token: string } {
    const token = randomBytes(32).toString('base64url');
    const user = this.store.createUser(nickname.trim(), hashToken(token));
    this.emit('changed');
    return { user, token };
  }

  authenticate(token: string | undefined): User | null {
    if (!token) return null;
    const user = this.store.getUserByTokenHash(hashToken(token));
    if (!user || user.bannedAt) return null;
    return user;
  }

  /** True when the token belongs to a guest the host has banned. */
  isBanned(token: string | undefined): boolean {
    return !!token && !!this.store.getUserByTokenHash(hashToken(token))?.bannedAt;
  }

  touch(user: User): void {
    if (Date.now() - user.lastSeenAt > 30_000) this.store.touchUser(user.id);
  }

  setOnline(userId: number, delta: 1 | -1): void {
    const n = (this.online.get(userId) ?? 0) + delta;
    if (n <= 0) this.online.delete(userId);
    else this.online.set(userId, n);
    this.store.touchUser(userId);
    this.emit('changed');
  }

  /** Where guests can search now, best first: Roon (while it plays songs), TIDAL (with developer keys), YouTube, SoundCloud. */
  searchSources(): SearchSource[] {
    const available: Record<SearchSource, boolean> = {
      roon: this.sources.isOk('roon'),
      tidal: this.sources.isOk('tidal-search'),
      youtube: this.sources.isOk('ytdlp'),
      soundcloud: this.sources.isOk('ytdlp'),
    };
    return (['roon', 'tidal', 'youtube', 'soundcloud'] as const).filter((s) => available[s]);
  }

  activeUserCount(): number {
    const cutoff = Date.now() - ACTIVE_WINDOW_MS;
    return this.store.listUsers().filter((u) => !u.bannedAt && (this.online.has(u.id) || u.lastSeenAt >= cutoff)).length;
  }

  // ---------- actions ----------

  async skipVote(user: User, vote: boolean): Promise<void> {
    const playing = this.playback.current;
    if (!playing) throw new UserError('Nothing is playing.');
    if (vote && this.canSkipNow(user, playing)) {
      await this.playback.skip(playing.id);
      return;
    }
    this.store.setVote('skip_votes', playing.id, user.id, vote);
    const votes = this.store.voters('skip_votes', [playing.id]).get(playing.id)?.size ?? 0;
    if (votes >= skipThreshold(this.activeUserCount(), this.store.getSettings())) {
      await this.playback.skip(playing.id);
    } else {
      this.emit('changed');
    }
  }

  async removeItem(user: User | 'host', itemId: number): Promise<void> {
    const item = this.store.getItem(itemId);
    if (!item) throw new UserError('No such song.', 404);
    const allowed = user === 'host' || user.role === 'cohost' || item.userId === user.id;
    if (!allowed) throw new UserError('You can only remove your own songs.', 403);
    if (item.status === 'playing') await this.playback.removeCurrent(itemId);
    else this.queue.remove(itemId);
  }

  /** Whether the user's skip vote skips at once: co-hosts, the adder (if allowed), and anyone during a song from earlier. */
  canSkipNow(user: User, playing: QueueItem): boolean {
    if (this.playback.filler) return true;
    return user.role === 'cohost' || (playing.userId === user.id && this.store.getSettings().adderCanSkip);
  }

  // ---------- host actions ----------

  renameUser(id: number, nickname: string): void {
    this.store.renameUser(id, nickname);
    this.emit('changed');
  }

  setRole(id: number, role: UserRole): void {
    this.store.setRole(id, role);
    this.emit('changed');
  }

  /** Bans a user: they lose access and their waiting songs are removed. */
  setBanned(id: number, banned: boolean): void {
    this.store.setBanned(id, banned);
    if (banned) {
      for (const item of this.store.listItems(['pending', 'queued'])) {
        if (item.userId === id) this.queue.remove(item.id);
      }
      this.emit('kicked', id);
    }
    this.emit('changed');
  }

  settings(): Settings {
    return this.store.getSettings();
  }

  /** Co-hosts: forgets a song that's done (every play of it) and deletes its files. */
  async removeFromHistory(user: User, itemId: number): Promise<void> {
    if (user.role !== 'cohost') throw new UserError('Only co-hosts can remove songs from the history.', 403);
    const item = this.store.getItem(itemId);
    if (!item || !FINISHED.includes(item.status)) throw new UserError('That song isn’t in the history anymore.', 404);
    await this.playback.forgetHistory(() => this.queue.eraseHistory(item.sourceRef), item.sourceRef);
    this.emit('changed');
  }

  /** Forgets the songs that are done and deletes their files, as if the party just started. */
  async eraseHistory(): Promise<number> {
    const erased = await this.playback.forgetHistory(() => this.queue.eraseHistory());
    this.emit('changed');
    return erased;
  }

  updateSettings(patch: Partial<Settings>): Settings {
    const next = this.store.updateSettings(patch);
    this.playback.settingsChanged();
    this.emit('changed');
    return next;
  }

  // ---------- views ----------

  buildBase(): BaseState {
    const settings = this.store.getSettings();
    const users = new Map(this.store.listUsers().map((u) => [u.id, u]));
    const playing = this.playback.current;
    const waiting = this.store.listItems(['queued', 'pending']);
    const voters = this.store.voters('votes', waiting.map((i) => i.id));
    const lastPlayed = this.store.lastPlayedAtByUser();
    const withVotes = waiting.map((item) => ({ item, voters: voters.get(item.id) ?? new Set<number>(), id: item.id, userId: item.userId, votes: voters.get(item.id)?.size ?? 0, addedAt: item.addedAt }));
    // Ready songs in predicted order, then songs still downloading.
    const ready = predictOrder(withVotes.filter((w) => w.item.status === 'queued'), lastPlayed, Date.now());
    const pending = withVotes.filter((w) => w.item.status === 'pending');
    return {
      settings,
      users,
      playing,
      // A song from earlier is skipped without votes; any on its row are from when it first played.
      skipVoters:
        playing && !this.playback.filler ? (this.store.voters('skip_votes', [playing.id]).get(playing.id) ?? new Set()) : new Set(),
      queue: [...ready, ...pending].map(({ item, voters }) => ({ item, voters })),
      recent: this.store.recentItems(Date.now() - RECENT_HISTORY_MS),
    };
  }

  /** The party as a guest sees it; `overInternet` when they're connected through the relay. */
  forUser(base: BaseState, user: User | null, overInternet = false): PartyStateView {
    const s = base.settings;
    const view = (item: QueueItem, voters: Set<number>): QueueItemView => toItemView(item, base.users, voters, user);
    let nowPlaying: NowPlayingView | null = null;
    if (base.playing) {
      const pb = this.playback;
      nowPlaying = {
        ...view(base.playing, new Set()),
        startedAt: base.playing.startedAt ?? Date.now(),
        positionMs: pb.positionMs,
        durationMs: pb.durationMs ?? base.playing.durationMs,
        paused: pb.state !== 'playing',
        starting: pb.state === 'starting' ? (pb.status ?? pb.alert ?? 'Starting…') : null,
        sampledAt: pb.sampledAt,
        skipVotes: base.skipVoters.size,
        skipNeeded: skipThreshold(this.activeUserCount(), s),
        skipVotedByMe: user ? base.skipVoters.has(user.id) : false,
        canSkipNow: user ? this.canSkipNow(user, base.playing) : false,
        filler: pb.filler,
      };
    }
    return {
      partyName: s.partyName,
      me: user ? userView(user) : null,
      nowPlaying,
      queue: base.queue.map(({ item, voters }) => view(item, voters)),
      myFailed: user
        ? this.store.failedItemsForUser(user.id, Date.now() - RECENT_FAILED_MS).map((i) => view(i, new Set()))
        : [],
      // A song from Roon is added again by its title and artist; others need their link or file.
      recent: base.recent.map((i) => ({ ...view(i, new Set()), addable: i.url !== null || i.filePath !== null || i.sourceKind === 'roon' })),
      limits: { maxQueuedPerUser: s.maxQueuedPerUser, maxUploadMb: s.maxUploadMb, maxDurationMin: s.maxDurationMin },
      searchSources: this.searchSources(),
      overInternet,
      serverTime: Date.now(),
    };
  }

  /** Addresses guests can open, most likely first. */
  guestUrls(): string[] {
    const { port } = this.guestPort.status();
    const url = (host: string) => (port === 80 ? `http://${host}` : `http://${host}:${port}`);
    const urls = lanAddresses().map(url);
    return urls.length > 0 ? urls : [url('localhost')];
  }

  /** How guests join over the Internet, while the relay is connected. */
  relayJoin(qrPath = '/api/display/qr.svg'): RelayJoinView | null {
    const join = this.relay.join();
    return join && { ...join, qrUrl: `${qrPath}?url=${encodeURIComponent(join.joinUrl)}` };
  }

  displayState(base: BaseState): DisplayStateView {
    const joinUrls = this.guestUrls();
    const relay = this.relayJoin();
    return {
      party: withoutHistory(this.forUser(base, null)),
      joinUrl: joinUrls[0]!,
      joinUrls,
      // Over the Internet, guests don't need the Wi-Fi.
      wifi: relay ? null : wifiView(base.settings),
      relay,
      serverTime: Date.now(),
    };
  }

  hostState(base: BaseState, volume: number | null, display: DisplayStatus, roon: RoonView): HostStateView {
    const counts = new Map<number, number>();
    for (const { item } of base.queue) counts.set(item.userId, (counts.get(item.userId) ?? 0) + 1);
    const users: HostUserView[] = [...base.users.values()].map((u) => ({
      ...userView(u),
      createdAt: u.createdAt,
      lastSeenAt: u.lastSeenAt,
      online: this.online.has(u.id),
      banned: !!u.bannedAt,
      queued: counts.get(u.id) ?? 0,
    }));
    const guestUrls = this.guestUrls();
    return {
      guestUrl: guestUrls[0]!,
      guestUrls,
      guestPort: this.guestPort.status(),
      wifi: wifiView(base.settings),
      relay: this.relay.status(),
      relayJoin: this.relayJoin('/api/host/qr'),
      party: withoutHistory(this.forUser(base, null)),
      users,
      sources: this.sources.current,
      settings: base.settings,
      playback: { state: this.playback.state, alert: this.playback.alert },
      volume,
      display,
      roon,
      history: this.store.countFinishedItems(),
    };
  }
}

function userView(u: User): UserView {
  return { id: u.id, nickname: u.nickname, role: u.role };
}

function toItemView(item: QueueItem, users: Map<number, User>, voters: Set<number>, me: User | null): QueueItemView {
  const adder = users.get(item.userId);
  return {
    id: item.id,
    addedBy: adder ? userView(adder) : { id: item.userId, nickname: '?', role: 'guest' },
    sourceKind: item.sourceKind,
    url: item.url,
    title: item.title,
    artist: item.artist,
    artworkUrl: item.artworkUrl,
    durationMs: item.durationMs,
    status: item.status,
    fallback: item.fallback,
    error: item.error,
    votes: voters.size,
    votedByMe: me ? voters.has(me.id) : false,
    mine: me ? item.userId === me.id : false,
    addedAt: item.addedAt,
  };
}

/** The party screen and the host page don't show "Played earlier": leaves it out of their messages. */
function withoutHistory(state: PartyStateView): PartyStateView {
  return { ...state, recent: [] };
}
