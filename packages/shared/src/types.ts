import { z } from 'zod';

export type SourceKind = 'spotify' | 'tidal' | 'ytdlp' | 'direct' | 'upload';
export type PlayKind = 'spotify' | 'tidal' | 'file';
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
  /** Set when a Spotify/TIDAL item is played via a YouTube match instead. */
  fallback: 'youtube' | null;
  error: string | null;
  votes: number;
  votedByMe: boolean;
  mine: boolean;
  addedAt: number;
}

export interface NowPlayingView extends QueueItemView {
  startedAt: number;
  positionMs: number;
  paused: boolean;
  /** Server clock when positionMs was sampled; clients interpolate from this. */
  sampledAt: number;
  skipVotes: number;
  skipNeeded: number;
  skipVotedByMe: boolean;
  canSkipNow: boolean;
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
  wifi: WifiView | null;
  serverTime: number;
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
  id: 'file' | 'ytdlp' | 'tidal' | 'spotify';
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

export interface HostStateView {
  guestUrl: string;
  guestUrls: string[];
  wifi: WifiView | null;
  party: PartyStateView;
  users: HostUserView[];
  sources: SourceHealth[];
  settings: Settings;
  playback: { state: 'idle' | 'starting' | 'playing' | 'paused'; alert: string | null };
  volume: number | null;
  display: DisplayStatus;
}

// ---- Settings ----

export const settingsSchema = z.object({
  partyName: z.string().min(1).max(60),
  maxQueuedPerUser: z.number().int().min(1).max(100),
  maxDurationMin: z.number().int().min(1).max(240),
  maxUploadMb: z.number().int().min(1).max(2000),
  skipMinVotes: z.number().int().min(1).max(100),
  skipRatio: z.number().min(0.05).max(1),
  adderCanSkip: z.boolean(),
  youtubeFallback: z.boolean(),
  normalizeLoudness: z.boolean(),
  spotifyEnabled: z.boolean(),
  tidalEnabled: z.boolean(),
  tidalDebugPort: z.number().int().min(1024).max(65535),
  /** Shown with a QR code next to the join code. An empty name hides it. */
  wifiName: z.string().max(32),
  wifiPassword: z.string().max(63),
  wifiSecurity: z.enum(['WPA', 'WEP', 'nopass']),
});
export type Settings = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  partyName: 'Badger Audio',
  maxQueuedPerUser: 3,
  maxDurationMin: 12,
  maxUploadMb: 100,
  skipMinVotes: 2,
  skipRatio: 0.5,
  adderCanSkip: true,
  youtubeFallback: true,
  normalizeLoudness: false,
  spotifyEnabled: true,
  tidalEnabled: true,
  tidalDebugPort: 9223,
  wifiName: '',
  wifiPassword: '',
  wifiSecurity: 'WPA',
};

// ---- Request bodies ----

export const joinSchema = z.object({ nickname: z.string().trim().min(1).max(24) });
export const addLinkSchema = z.object({ link: z.string().trim().min(1).max(2000) });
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
