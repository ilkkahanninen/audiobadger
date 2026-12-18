import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { LogController } from 'fastify';
import type { WebSocket } from 'ws';
import type { DisplayServerMessage, HostServerMessage, PlayKind, RoonView, ServerMessage, Settings } from '@badger/shared';
import { loadConfig } from './config.ts';
import { openDb } from './db/db.ts';
import { KioskDisplay } from './display/kiosk.ts';
import { Store, type QueueItem } from './db/store.ts';
import { GuestListener } from './http/guest-listener.ts';
import { currentUser, isHostRequest, isLoopback, isRelayed, registerRoutes } from './http/routes.ts';
import { CoverArt } from './media/cover-art.ts';
import { LoudnessGains } from './media/loudness.ts';
import { YtDlp } from './media/ytdlp.ts';
import { Party } from './party.ts';
import { MpvAdapter } from './playback/adapters/mpv.ts';
import { SpotifyDesktopAdapter } from './playback/adapters/spotify-desktop.ts';
import { TidalDesktopAdapter } from './playback/adapters/tidal-desktop.ts';
import { RoonAdapter, roonImageUrl } from './playback/adapters/roon.ts';
import type { PlayerAdapter, Players } from './playback/adapters/types.ts';
import { PlaybackController } from './playback/controller.ts';
import { NowPlayingFile } from './playback/now-playing.ts';
import { relayTarget } from './relay/local-proxy.ts';
import { RelayClient, type RelayConfig } from './relay/relay-client.ts';
import { FillerPicker } from './playback/filler.ts';
import { QueueService, roonSourceRef, type NativeCheck, type Searchers } from './queue/queue-service.ts';
import { TidalApi } from './resolve/tidal-api.ts';
import { RoonConnection } from './roon/connection.ts';
import { RoonLibrary } from './roon/library.ts';
import { SourceMonitor } from './sources.ts';

const config = loadConfig();
const app = Fastify({
  // Readable logs: this runs in a terminal on the host's laptop, not in a log pipeline.
  logger: { level: 'info', transport: { target: 'pino-pretty', options: { ignore: 'pid,hostname,reqId', translateTime: 'HH:MM:ss' } } },
  logController: new LogController({ disableRequestLogging: true }),
  bodyLimit: 1_000_000,
});
const log = app.log;

// ---------- wiring ----------

const store = new Store(openDb(config.dbPath));
if (config.dataDirMovedFrom) {
  store.moveFilePaths(config.dataDirMovedFrom, config.dataDir);
  log.info(`Moved the data from ${config.dataDirMovedFrom} to ${config.dataDir}`);
}
const ytdlp = new YtDlp(config.binDir);
// BADGER_MPV_AO=null silences playback (for tests).
const gains = new LoudnessGains(store, log);
const mpv = new MpvAdapter(config.dataDir, process.env.BADGER_MPV_AO ? [`--ao=${process.env.BADGER_MPV_AO}`] : [], (item) => gains.of(item));
const settings = () => store.getSettings();
// TIDAL's player is checked against the song lengths in TIDAL's catalog, when TIDAL search is set up.
const tidal = new TidalDesktopAdapter(settings, (trackId) => (tidalApi.configured ? tidalApi.durationOf(trackId) : Promise.resolve(null)));
const spotify = new SpotifyDesktopAdapter(settings);
const roonConnection = new RoonConnection(join(config.dataDir, 'roon.json'), '1.0', log);
const roonLibrary = new RoonLibrary(settings, config.mediaDir, log);
const roon = new RoonAdapter(roonConnection, roonLibrary, settings);
const byKind = new Map<PlayKind, PlayerAdapter>([
  ['file', mpv],
  ['tidal', tidal],
  ['spotify', spotify],
]);
// While Roon is on, every song plays in its zone: files once they can be added to its library.
const viaRoon = (item: QueueItem) =>
  roon.active && (item.playKind !== 'file' || (roonLibrary.status === 'ok' && !roonLibrary.hasFailed(item)));
const players: Players = {
  all: [mpv, tidal, spotify, roon],
  for: (item) => (viaRoon(item) ? roon : byKind.get(item.playKind)),
};
const tidalApi = new TidalApi(settings);
const sources = new SourceMonitor(ytdlp, [roon, mpv, spotify, tidal, tidalApi]);
// Spotify/TIDAL links play through Roon if its catalog has them, otherwise in their app. Songs
// found by searching Roon play only through Roon.
const nativeCheck: NativeCheck = async (provider, meta) => {
  if (roon.active) {
    try {
      const { query, match, tracks } = await roon.find(meta);
      if (match) return true;
      log.info(
        { query, title: meta.title, artist: meta.artist, results: tracks.slice(0, 8).map((t) => `${t.title} — ${t.subtitle}`) },
        'Roon found no match',
      );
      return 'Roon couldn’t find that song.';
    } catch (err) {
      log.warn({ err: (err as Error).message }, 'Roon search failed');
    }
  }
  if (provider === 'roon') return 'Roon isn’t playing songs right now.';
  return sources.isOk(provider) || `${provider === 'spotify' ? 'Spotify' : 'TIDAL'} playback isn't available right now.`;
};
// Guests' searches besides YouTube's. Which ones are offered is decided by Party.searchSources.
const searchers: Searchers = {
  roon: async (query) =>
    (await roon.search(query)).map((t) => ({
      sourceRef: roonSourceRef(t.title, t.subtitle),
      link: null,
      roon: { title: t.title, artist: t.subtitle, imageKey: t.imageKey ?? null },
      title: t.title,
      artist: t.subtitle || null,
      artworkUrl: t.imageKey ? roonImageUrl(t.imageKey) : null,
      durationMs: null,
    })),
  tidal: async (query) =>
    (await tidalApi.search(query)).map((t) => ({
      sourceRef: `tidal:track:${t.id}`,
      link: `https://tidal.com/browse/track/${t.id}`,
      roon: null,
      title: t.title,
      artist: t.artist,
      artworkUrl: t.artworkUrl,
      durationMs: t.durationMs,
    })),
};
const covers = new CoverArt(config.mediaDir, log);
const queue = new QueueService(store, config, ytdlp, sources, log, { nativeCheck, searchers, gains, covers });
// Songs from earlier: files play with mpv; Spotify/TIDAL songs only while their app or Roon works.
const fillers = new FillerPicker(store, { canPlay: (kind) => kind === 'file' || sources.isOk(kind) || roon.active });
const playback = new PlaybackController(store, players, queue, log, fillers, new NowPlayingFile(join(config.dataDir, 'now-playing.json')));
const guestListener = new GuestListener(
  app.server,
  { mainPort: config.port, host: config.host, override: config.guestPortOverride },
  log,
);
// Guests over the Internet: their requests come from the relay and are played against this server.
const relay = new RelayClient(relayTarget(config), log);
const relayConfig = (s: Settings): RelayConfig => ({
  enabled: s.relayEnabled,
  host: s.relayHost,
  key: s.relayKey,
  password: s.relayPassword,
  partyName: s.partyName,
  maxUploadBytes: s.maxUploadMb * 1_000_000,
});
const party = new Party(store, queue, playback, sources, guestListener, relay);
const kiosk = new KioskDisplay(config.dataDir, log);
void kiosk.refreshScreens();

// ---------- realtime ----------

/** Each guest's socket: whose it is, and whether it's over the Internet (through the relay). */
const guestSockets = new Map<WebSocket, { userId: number | null; overInternet: boolean }>();
const hostSockets = new Set<WebSocket>();
const displaySockets = new Set<WebSocket>();

let broadcastTimer: NodeJS.Timeout | null = null;
function scheduleBroadcast(): void {
  broadcastTimer ??= setTimeout(() => {
    broadcastTimer = null;
    broadcast();
  }, 50);
}

function send(ws: WebSocket, msg: unknown): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function broadcast(): void {
  if (guestSockets.size === 0 && hostSockets.size === 0 && displaySockets.size === 0) return;
  const base = party.buildBase();
  for (const [ws, { userId, overInternet }] of guestSockets) {
    const user = userId !== null ? (store.getUser(userId) ?? null) : null;
    send(ws, { type: 'state', state: party.forUser(base, user?.bannedAt ? null : user, overInternet) } satisfies ServerMessage);
  }
  if (hostSockets.size > 0) {
    const state = party.hostState(base, kiosk.status(), roonView());
    for (const ws of hostSockets) send(ws, { type: 'host-state', state } satisfies HostServerMessage);
  }
  if (displaySockets.size > 0) {
    const state = party.displayState(base);
    for (const ws of displaySockets) send(ws, { type: 'display-state', state, build: webBuild } satisfies DisplayServerMessage);
  }
}

function roonView(): RoonView {
  return {
    connected: roonConnection.paired,
    core: roonConnection.coreName,
    zones: roonConnection.zones().map((z) => ({ id: z.id, name: z.name })),
  };
}

/** Connects to Roon once it's turned on, and gives back zones AudioBadger no longer plays in. */
function syncRoon(): void {
  const s = store.getSettings();
  if (s.roonEnabled) roonConnection.start();
  if (!roon.busy) void roon.release(s.roonEnabled ? s.roonZoneId : null);
}

party.on('changed', scheduleBroadcast);
party.on('changed', syncRoon);
roonConnection.on('changed', () => {
  void sources.refresh();
  scheduleBroadcast();
  playback.kick();
});
// Copy files into Roon's library while they wait in the queue.
queue.on('changed', () => {
  if (!roon.active || roonLibrary.status !== 'ok') return;
  for (const item of store.listItems(['queued'])) roonLibrary.prepare(item);
});
kiosk.on('changed', scheduleBroadcast);
// A source coming back can make songs from earlier playable.
sources.on('changed', () => playback.kick());
guestListener.on('changed', scheduleBroadcast);
relay.on('changed', scheduleBroadcast);
party.on('kicked', (userId) => {
  for (const [ws, { userId: id }] of guestSockets) {
    if (id === userId) {
      send(ws, { type: 'kicked' } satisfies ServerMessage);
      ws.close();
    }
  }
});

// ---------- http ----------

await app.register(cookie);
await app.register(multipart);
await app.register(websocket);

const hasWebBuild = existsSync(join(config.webDistDir, 'index.html'));
/** Changes with each build of the web pages: the party screen reloads itself when it does. */
const webBuild = hasWebBuild
  ? createHash('sha256').update(readFileSync(join(config.webDistDir, 'index.html'))).digest('hex').slice(0, 16)
  : null;
await app.register(fastifyStatic, {
  root: hasWebBuild ? config.webDistDir : config.mediaDir,
  wildcard: false,
  serve: hasWebBuild,
});

registerRoutes(app, {
  party,
  config,
  ytdlp,
  tidal,
  spotify,
  kiosk,
  guestListener,
  relay,
  settingsChanged: (patch) => {
    syncRoon();
    relay.apply(relayConfig(party.settings()));
    if (patch.roonEnabled !== undefined || patch.roonZoneId !== undefined || patch.roonFolder !== undefined) {
      void roonLibrary.check().then(() => sources.refresh());
    }
  },
  roonImage: (key) => roon.image(key),
});

app.register(async (ws) => {
  ws.get('/ws', { websocket: true }, (socket, req) => {
    const user = currentUser(req, party);
    const overInternet = isRelayed(req);
    guestSockets.set(socket, { userId: user?.id ?? null, overInternet });
    if (user) party.setOnline(user.id, 1);
    send(socket, { type: 'state', state: party.forUser(party.buildBase(), user, overInternet) } satisfies ServerMessage);
    socket.on('close', () => {
      guestSockets.delete(socket);
      if (user) party.setOnline(user.id, -1);
    });
  });

  ws.get('/ws/host', { websocket: true }, (socket, req) => {
    if (!isHostRequest(req)) {
      socket.close(4003, 'Host controls are only available on the laptop.');
      return;
    }
    hostSockets.add(socket);
    void kiosk.refreshScreens().then(scheduleBroadcast);
    send(socket, {
      type: 'host-state',
      state: party.hostState(party.buildBase(), kiosk.status(), roonView()),
    } satisfies HostServerMessage);
    socket.on('close', () => hostSockets.delete(socket));
  });

  // The TV/kiosk display: public party info only, and it doesn't count as a guest.
  ws.get('/ws/display', { websocket: true }, (socket, req) => {
    displaySockets.add(socket);
    // The kiosk browser we launched identifies itself, so we can tell when its window is gone.
    const isKiosk = isLoopback(req) && new URL(req.url, 'http://x').searchParams.get('kiosk') === '1';
    if (isKiosk) kiosk.pageConnection(1);
    send(socket, { type: 'display-state', state: party.displayState(party.buildBase()), build: webBuild } satisfies DisplayServerMessage);
    socket.on('close', () => {
      displaySockets.delete(socket);
      if (isKiosk) kiosk.pageConnection(-1);
    });
  });
});

// Single-page app: serve index.html for client routes like /host.
app.setNotFoundHandler((req, reply) => {
  if (req.method === 'GET' && hasWebBuild && !req.url.startsWith('/api/') && !req.url.startsWith('/ws')) {
    return reply.sendFile('index.html');
  }
  return reply.status(404).send({ error: 'Not found' });
});

// ---------- lifecycle ----------

// A promise someone forgot to handle shouldn't end the party: it's logged, and the music plays on.
process.on('unhandledRejection', (err) => log.error({ err }, 'unhandled rejection'));

syncRoon();
void roonLibrary.check();
sources.start();
queue.init();
playback.init();
void kiosk.resume();
const timers = [
  setInterval(() => void queue.cleanupFiles().catch((err) => log.warn(err, 'cleanup failed')), 10 * 60_000),
  // Keeps the "active users" count fresh as guests drift away.
  setInterval(scheduleBroadcast, 60_000),
];

await app.listen({ port: config.port, host: config.host });
await guestListener.apply(store.getSettings().guestPort);
relay.apply(relayConfig(store.getSettings()));
if (!hasWebBuild && store.getSettings().relayEnabled) {
  log.warn('Guests over the Internet get the app only once it’s built: run `npm run build`.');
}
log.info(`Guests: ${party.guestUrls().join('  ')}`);
log.info(`Host:   http://127.0.0.1:${config.uiPort}/host`);
log.info(`Data:   ${config.dataDir}`);
if (!hasWebBuild && !config.dev) log.warn('Web UI not built; run `npm run build` first.');

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`${signal} received, shutting down`);
  const leftOn = [playback.current ? 'the song' : null, kiosk.status().running ? 'the party screen' : null].filter(Boolean);
  timers.forEach(clearInterval);
  sources.stop();
  kiosk.detach();
  await playback.dispose();
  await guestListener.close();
  relay.close();
  await app.close();
  if (leftOn.length > 0) {
    log.info(
      `Left ${leftOn.join(' and ')} on: AudioBadger carries on with them if it starts again within 10 minutes. To stop for the night, press Pause and Close party screen on the host page before quitting.`,
    );
  }
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

