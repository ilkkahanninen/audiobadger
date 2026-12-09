import { z } from 'zod';

/** `roon`: a song found by searching Roon; it plays through Roon, found again by title and artist. */
export type SourceKind = 'spotify' | 'tidal' | 'ytdlp' | 'direct' | 'upload' | 'roon';
export type PlayKind = 'spotify' | 'tidal' | 'file' | 'roon';
/** Where guests can search for songs, in the order the tabs are shown. */
export const SEARCH_SOURCES = ['roon', 'tidal', 'youtube', 'soundcloud'] as const;
export type SearchSource = (typeof SEARCH_SOURCES)[number];
export type ItemStatus = 'pending' | 'queued' | 'playing' | 'played' | 'skipped' | 'failed' | 'removed';
export type UserRole = 'guest' | 'cohost';

export interface UserView {
  id: number;
  nickname: string;
  role: UserRole;
}

export interface QueueItemView {
  id: number;
  addedBy: UserView;
  sourceKind: SourceKind;
  /** Original link (null for uploads). */
  url: string | null;
  title: string;
  artist: string | null;
  artworkUrl: string | null;
  durationMs: number | null;
  status: ItemStatus;
  /** Set when a Spotify/TIDAL/Roon item is played via a YouTube match instead. */
  fallback: 'youtube' | null;
  error: string | null;
  votes: number;
  votedByMe: boolean;
  mine: boolean;
  addedAt: number;
  /** Songs that are done: whether it can be added again (links can; uploads while their file is kept). */
  addable?: boolean;
}

/** An album or playlist link: its songs, for the guest to pick from. Nothing has been added yet. */
export interface CollectionView {
  kind: 'album' | 'playlist';
  title: string;
  /** The album's artist, or who made the playlist. */
  by: string | null;
  artworkUrl: string | null;
  sourceKind: SourceKind;
  tracks: CollectionTrackView[];
  /** The service lists only this many; the album or playlist may have more songs. */
  truncated: boolean;
  /** How many songs this guest can add now. */
  room: number;
}

export interface CollectionTrackView {
  /** A link to the single song, added like any other link. */
  link: string;
  title: string;
  artist: string | null;
  durationMs: number | null;
  /** Why it can't be added, e.g. it's too long. */
  problem: string | null;
}

/** A song found by searching: added through its link, or for Roon, its title and artist. */
export interface SearchResultView {
  /** Identifies the result in its list. */
  key: string;
  link: string | null;
  /** What to add, for a song found on Roon (it has no link). */
  roon: { title: string; artist: string; imageKey: string | null } | null;
  title: string;
  artist: string | null;
  artworkUrl: string | null;
  durationMs: number | null;
  /** Why it can't be added, e.g. it's too long. */
  problem: string | null;
  /** It's already playing, or waiting as this guest's pick or someone else's (adding it again votes for it). */
  inQueue: 'playing' | 'yours' | 'waiting' | null;
}

export interface NowPlayingView extends QueueItemView {
  startedAt: number;
  positionMs: number;
  paused: boolean;
  /** The song hasn't started yet: what's going on, e.g. "Copying the song to Roon… 45%". Null once it plays. */
  starting: string | null;
  /** Server clock when positionMs was sampled; clients interpolate from this. */
  sampledAt: number;
  skipVotes: number;
  skipNeeded: number;
  skipVotedByMe: boolean;
  canSkipNow: boolean;
  /** A song from earlier, playing because the queue is empty (not someone's pick). */
  filler: boolean;
}

export interface PartyStateView {
  partyName: string;
  me: UserView | null;
  nowPlaying: NowPlayingView | null;
  /** Items waiting to play, in predicted play order (pending downloads last). */
  queue: QueueItemView[];
  /** Recently failed items of this user, so they can see why. */
  myFailed: QueueItemView[];
  recent: QueueItemView[];
  limits: { maxQueuedPerUser: number; maxUploadMb: number; maxDurationMin: number };
  /** Where songs can be searched for, not only added by link. Empty: nowhere. */
  searchSources: SearchSource[];
  /**
   * This guest is connected over the Internet (through the relay), so links only to sites yt-dlp
   * knows can be added (see supportedSite), not any web page.
   */
  overInternet: boolean;
  serverTime: number;
}

export type ServerMessage = { type: 'state'; state: PartyStateView } | { type: 'kicked' };
export type HostServerMessage = { type: 'host-state'; state: HostStateView };

// ---- Display (TV / kiosk screen) ----

/** The Wi-Fi guests should join, when the host has entered it. Never sent to guests. */
export interface WifiView {
  name: string;
  /** Null for networks without a password. */
  password: string | null;
  /** The standard Wi-Fi QR code, which phones join by scanning. Changes when the details do. */
  qrUrl: string;
}

export interface DisplayStateView {
  party: PartyStateView;
  /** Default address guests should open; the display may be told to show another one. */
  joinUrl: string;
  joinUrls: string[];
  /** Hidden while guests join over the Internet: they don't need the Wi-Fi then. */
  wifi: WifiView | null;
  /** How to join over the Internet, while the relay is connected. */
  relay: RelayJoinView | null;
  serverTime: number;
}

/** Joining through the relay (guests over the Internet). Never sent to guests. */
export interface RelayJoinView {
  /** The address guests open, like https://party.example.com. */
  url: string;
  /** The address as shown: without https://. */
  host: string;
  /** What guests type to get in, as the host wrote it. */
  password: string;
  /** The address with a key that logs in without the password: what the QR code holds. */
  joinUrl: string;
  /** The QR code of joinUrl. */
  qrUrl: string;
}

export interface RelayStatusView {
  /** off: not in use; error: see `error` (it keeps trying unless the settings are incomplete). */
  state: 'off' | 'connecting' | 'connected' | 'error';
  error: string | null;
  /** Wrong passwords guests have typed since AudioBadger connected. */
  failedLogins: number;
  /** Password logins are paused until then (ms), after too many wrong passwords. */
  lockedUntil: number | null;
}

export type DisplayServerMessage = { type: 'display-state'; state: DisplayStateView };

export interface ScreenInfo {
  id: number;
  name: string;
  /** Top-left origin, in points. */
  x: number;
  y: number;
  width: number;
  height: number;
  main: boolean;
}

export interface DisplayStatus {
  /** Browser used for kiosk mode, or null if none is installed. */
  browser: string | null;
  /** The host asked for the kiosk to be open. */
  running: boolean;
  /** The kiosk page is loaded and receiving updates. */
  connected: boolean;
  screen: string | null;
  screens: ScreenInfo[];
  error: string | null;
}

// ---- Host-only views ----

export type IncognitoState = 'on' | 'off' | 'unsupported' | 'unknown';

export interface SourceHealth {
  id: 'file' | 'ytdlp' | 'tidal' | 'spotify' | 'roon' | 'tidal-search';
  label: string;
  ok: boolean;
  detail: string;
  version?: string;
  incognito: IncognitoState;
  /** Turned off by the host (not a problem to fix). */
  disabled?: boolean;
  /** For sources played by a desktop app: whether the app is running. */
  appRunning?: boolean;
}

export interface HostUserView extends UserView {
  createdAt: number;
  lastSeenAt: number;
  online: boolean;
  banned: boolean;
  queued: number;
}

/** The port in guests' address. */
export interface GuestPortStatus {
  port: number;
  /** Why the port in Settings couldn't be opened; guests use the main port until it can. */
  error: string | null;
  /** The port is set by BADGER_PUBLIC_PORT (development), not Settings. */
  override: boolean;
}

/** Roon, for the zone picker in Settings. */
export interface RoonView {
  /** AudioBadger is paired with a Roon Core (enabled in Roon's Settings → Extensions). */
  connected: boolean;
  /** The Core's name, e.g. "Studio". */
  core: string | null;
  zones: { id: string; name: string }[];
}

export interface HostStateView {
  guestUrl: string;
  guestUrls: string[];
  guestPort: GuestPortStatus;
  wifi: WifiView | null;
  relay: RelayStatusView;
  /** How to join over the Internet, while the relay is connected. */
  relayJoin: RelayJoinView | null;
  party: PartyStateView;
  users: HostUserView[];
  sources: SourceHealth[];
  settings: Settings;
  playback: { state: 'idle' | 'starting' | 'playing' | 'paused'; alert: string | null };
  /** The Mac's volume, or the Roon zone's while songs play through Roon. */
  volume: number | null;
  display: DisplayStatus;
  roon: RoonView;
  /** How many songs are done (played, skipped, failed or removed); Settings can erase them. */
  history: number;
}

// ---- Settings ----

export const settingsSchema = z.object({
  partyName: z.string().min(1).max(60),
  /** Port of guests' address; 80 leaves the number out. The host page stays on the main port. */
  guestPort: z.number().int().min(1).max(65535),
  maxQueuedPerUser: z.number().int().min(1).max(100),
  maxDurationMin: z.number().int().min(1).max(240),
  maxUploadMb: z.number().int().min(1).max(2000),
  skipMinVotes: z.number().int().min(1).max(100),
  skipRatio: z.number().min(0.05).max(1),
  adderCanSkip: z.boolean(),
  youtubeFallback: z.boolean(),
  normalizeLoudness: z.boolean(),
  /** When the queue is empty, play random songs that already played; a new song takes over at once. */
  fillWithPastSongs: z.boolean(),
  spotifyEnabled: z.boolean(),
  tidalEnabled: z.boolean(),
  tidalDebugPort: z.number().int().min(1024).max(65535),
  /** A TIDAL developer app's credentials, for searching TIDAL. Empty: no TIDAL search. */
  tidalClientId: z.string().trim().max(100),
  tidalClientSecret: z.string().trim().max(200),
  /** Whose TIDAL catalog to search (ISO country code). Empty: this Mac's region. */
  tidalCountry: z
    .string()
    .trim()
    .toUpperCase()
    .refine((v) => v === '' || /^[A-Z]{2}$/.test(v), 'The country must be a two-letter code, like FI or US.'),
  /** Play songs in a Roon zone instead of on this Mac. */
  roonEnabled: z.boolean(),
  roonZoneId: z.string().max(200),
  /** Roon's watched folder as mounted on this Mac; uploads and downloads are copied there. Empty: they play on this Mac. */
  roonFolder: z.string().max(1000).refine((v) => v === '' || v.startsWith('/'), 'Roon’s folder must be a full path, like /Volumes/Music.'),
  /** Shown with a QR code next to the join code. An empty name hides it. */
  wifiName: z.string().max(32),
  wifiPassword: z.string().max(63),
  wifiSecurity: z.enum(['WPA', 'WEP', 'nopass']),
  /**
   * Guests over the Internet, through a relay (apps/relay). Checked when connecting, not here:
   * a stored value this schema refuses would reset every setting.
   */
  relayEnabled: z.boolean(),
  /** The relay's address, like party.example.com. */
  relayHost: z.string().trim().max(300),
  /** The relay's RELAY_KEY. */
  relayKey: z.string().trim().max(200),
  /** What guests type to get in; 4 letters is enough, as the relay limits guessing. */
  relayPassword: z.string().trim().max(40),
});
export type Settings = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  partyName: 'AudioBadger',
  guestPort: 80,
  maxQueuedPerUser: 3,
  maxDurationMin: 12,
  maxUploadMb: 100,
  skipMinVotes: 2,
  skipRatio: 0.5,
  adderCanSkip: true,
  youtubeFallback: true,
  normalizeLoudness: false,
  fillWithPastSongs: false,
  spotifyEnabled: true,
  tidalEnabled: true,
  tidalDebugPort: 9223,
  tidalClientId: '',
  tidalClientSecret: '',
  tidalCountry: '',
  roonEnabled: false,
  roonZoneId: '',
  roonFolder: '',
  wifiName: '',
  wifiPassword: '',
  wifiSecurity: 'WPA',
  relayEnabled: false,
  relayHost: '',
  relayKey: '',
  relayPassword: '',
};

// ---- Request bodies ----

export const joinSchema = z.object({ nickname: z.string().trim().min(1).max(24) });
export const addLinkSchema = z.object({ link: z.string().trim().min(1).max(2000) });
export const searchSchema = z.object({ q: z.string().trim().min(1).max(200), source: z.enum(SEARCH_SOURCES).default('youtube') });
/** A song found by searching Roon. */
export const roonAddSchema = z.object({
  title: z.string().trim().min(1).max(300),
  artist: z.string().trim().max(300),
  imageKey: z.string().trim().max(200).nullable().default(null),
});
export const voteSchema = z.object({ vote: z.boolean() });
export const renameSchema = z.object({ nickname: z.string().trim().min(1).max(24) });
export const roleSchema = z.object({ role: z.enum(['guest', 'cohost']) });
export const volumeSchema = z.object({ volume: z.number().int().min(0).max(100) });
export const openDisplaySchema = z.object({
  screenId: z.number().int().min(0).optional(),
  joinUrl: z.string().url().optional(),
});

export interface ApiError {
  error: string;
}
