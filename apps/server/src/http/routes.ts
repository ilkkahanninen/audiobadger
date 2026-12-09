import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import {
  AUDIO_EXTENSIONS,
  addLinkSchema,
  openDisplaySchema,
  joinSchema,
  renameSchema,
  roleSchema,
  roonAddSchema,
  searchSchema,
  settingsSchema,
  volumeSchema,
  voteSchema,
  type Settings,
} from '@badger/shared';
import { RELAYED_HEADER } from '@badger/relay/protocol';
import type { AppConfig } from '../config.ts';
import { NicknameTakenError, type User } from '../db/store.ts';
import type { KioskDisplay } from '../display/kiosk.ts';
import type { GuestListener } from './guest-listener.ts';
import type { YtDlp } from '../media/ytdlp.ts';
import type { Party } from '../party.ts';
import type { RelayClient } from '../relay/relay-client.ts';
import type { SpotifyDesktopAdapter } from '../playback/adapters/spotify-desktop.ts';
import { roonImageUrl } from '../playback/adapters/roon.ts';
import type { TidalDesktopAdapter } from '../playback/adapters/tidal-desktop.ts';
import { UserError } from '../queue/queue-service.ts';
import { wifiQrText } from '../wifi.ts';

export const COOKIE = 'ba_device';
const ONE_YEAR_S = 365 * 24 * 3600;

export interface RouteDeps {
  party: Party;
  config: AppConfig;
  ytdlp: YtDlp;
  tidal: TidalDesktopAdapter;
  spotify: SpotifyDesktopAdapter;
  kiosk: KioskDisplay;
  guestListener: GuestListener;
  relay: Pick<RelayClient, 'unlock'>;
  refreshVolume: () => Promise<void>;
  /** Sets the Mac's volume, or the Roon zone's while songs play through Roon. */
  setVolume: (volume: number) => Promise<void>;
  settingsChanged: (patch: Partial<Settings>) => void;
  /** Artwork of a song found by searching Roon; null when Roon is off or has none. */
  roonImage: (key: string) => Promise<{ contentType: string; data: Buffer } | null>;
}

const idParam = z.object({ id: z.coerce.number().int().positive() });

/** True only for requests made on the laptop itself (also through the dev proxy). */
export function isLoopback(req: FastifyRequest): boolean {
  // Guests over the Internet: the relay's requests are made on the laptop, for them.
  if (isRelayed(req)) return false;
  const loop = (ip: string) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  if (!loop(req.socket.remoteAddress ?? '')) return false;
  const xff = req.headers['x-forwarded-for'];
  if (!xff) return true;
  return String(xff)
    .split(',')
    .every((ip) => loop(ip.trim()));
}

const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

function isLoopbackUrl(value: string): boolean {
  try {
    return LOOPBACK_NAMES.has(new URL(value).hostname);
  } catch {
    return false;
  }
}

/**
 * True for host controls used from this app's own page on the laptop. Being on the laptop isn't
 * enough: another website open in the host's browser connects from the laptop too. Its requests
 * carry its own Origin, or are marked cross-site, and a site that re-points its name at the laptop
 * (DNS rebinding) still sends its own name as Host.
 */
export function isHostRequest(req: FastifyRequest): boolean {
  if (!isLoopback(req)) return false;
  if (!isLoopbackUrl(`http://${req.headers.host ?? ''}`)) return false;
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = req.headers.origin;
  return origin === undefined || isLoopbackUrl(origin);
}

/** Came from a guest over the Internet, through the relay (see relay/local-proxy.ts). */
export function isRelayed(req: FastifyRequest): boolean {
  return req.headers[RELAYED_HEADER] !== undefined;
}

/** What guests may use through the relay: METHOD and route pattern. GET allows HEAD too. */
const RELAYED_ROUTES = new Set([
  'GET /api/state',
  'POST /api/join',
  'POST /api/me/name',
  'POST /api/queue',
  'GET /api/search',
  'POST /api/queue/roon',
  'GET /api/roon/image/:key',
  'POST /api/uploads',
  'POST /api/queue/:id/vote',
  'DELETE /api/queue/:id',
  'POST /api/history/:id/add',
  'DELETE /api/history/:id',
  'POST /api/skip',
  'GET /art/:file',
  'GET /ws',
]);

/**
 * Whether a request through the relay may reach the route: the guest API, and the app's own
 * files and page. Decided by the route the router matched, after it decoded the path, so no way of
 * writing a path reaches something else. `pattern` is undefined when no route matched.
 */
export function relayedAllowed(method: string, pattern: string | undefined): boolean {
  const m = method === 'HEAD' ? 'GET' : method;
  // No route: the app's page for client routes like /, or a 404.
  if (pattern === undefined) return m === 'GET';
  if (RELAYED_ROUTES.has(`${m} ${pattern}`)) return true;
  return m === 'GET' && !/^\/(api|ws)(\/|$)/.test(pattern);
}

export function currentUser(req: FastifyRequest, party: Party): User | null {
  return party.authenticate(req.cookies[COOKIE]);
}

function requireUser(req: FastifyRequest, party: Party): User {
  const user = currentUser(req, party);
  if (!user) throw new UserError('Join the party first.', 401);
  party.touch(user);
  return user;
}

export function registerRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { party, config } = deps;

  // Guests over the Internet reach only what guests may use, on every route (also the app's files).
  app.addHook('onRequest', async (req, reply) => {
    if (isRelayed(req) && !relayedAllowed(req.method, req.routeOptions.url)) {
      return reply.status(404).send({ error: 'Not found' });
    }
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof UserError) return reply.status(err.status).send({ error: err.message });
    if (err instanceof NicknameTakenError) return reply.status(409).send({ error: err.message });
    if (err instanceof z.ZodError) return reply.status(400).send({ error: err.issues[0]?.message ?? 'Invalid request' });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.status(status).send({ error: (err as Error).message });
    app.log.error(err);
    return reply.status(500).send({ error: 'Something went wrong.' });
  });

  // ---------- guest API ----------

  app.get('/api/state', async (req) => {
    const user = currentUser(req, party);
    if (user) party.touch(user);
    return party.forUser(party.buildBase(), user, isRelayed(req));
  });

  app.post('/api/join', async (req, reply) => {
    const { nickname } = joinSchema.parse(req.body);
    const existing = currentUser(req, party);
    if (existing) return party.forUser(party.buildBase(), existing, isRelayed(req));
    // Banned guests don't count as joined, but they don't get to join again as someone new either.
    if (party.isBanned(req.cookies[COOKIE])) throw new UserError('You’ve been removed from this party.', 403);
    const { user, token } = party.join(nickname);
    reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', maxAge: ONE_YEAR_S });
    return party.forUser(party.buildBase(), user, isRelayed(req));
  });

  // A guest changes their own name. A name someone else has is refused (409).
  app.post('/api/me/name', async (req) => {
    const user = requireUser(req, party);
    const { nickname } = renameSchema.parse(req.body);
    party.renameUser(user.id, nickname);
    return { nickname };
  });

  app.post('/api/queue', async (req) => {
    const user = requireUser(req, party);
    const { link } = addLinkSchema.parse(req.body);
    const result = await party.queue.submitLink(user, link, { overInternet: isRelayed(req) });
    if ('collection' in result) return result;
    const { item, duplicate, voted } = result;
    return { itemId: item.id, duplicate, voted, title: item.title };
  });

  app.get('/api/search', async (req) => {
    const user = requireUser(req, party);
    const { q, source } = searchSchema.parse(req.query);
    if (!party.searchSources().includes(source)) throw new UserError('Searching there isn’t available right now. Try another tab.');
    return { results: await party.queue.search(user, q, source) };
  });

  // A song found by searching Roon (it has no link).
  app.post('/api/queue/roon', async (req) => {
    const user = requireUser(req, party);
    const { title, artist, imageKey } = roonAddSchema.parse(req.body);
    const artworkUrl = imageKey ? roonImageUrl(imageKey) : null;
    const { item, duplicate, voted } = await party.queue.addRoonTrack(user, { title, artist: artist || null, artworkUrl });
    return { itemId: item.id, duplicate, voted, title: item.title };
  });

  // Artwork of songs found on Roon: public, as the party screen shows it too.
  app.get('/api/roon/image/:key', async (req, reply) => {
    const { key } = z.object({ key: z.string().min(1).max(200) }).parse(req.params);
    const image = await deps.roonImage(key);
    if (!image) return reply.status(404).send({ error: 'No such image.' });
    return reply.header('content-type', image.contentType).header('cache-control', 'public, max-age=86400').send(image.data);
  });

  app.post('/api/uploads', async (req) => {
    const user = requireUser(req, party);
    const maxBytes = party.buildBase().settings.maxUploadMb * 1_000_000;
    const file = await req.file({ limits: { fileSize: maxBytes, files: 1 } });
    if (!file) throw new UserError('No file received.');
    const ext = extname(file.filename).toLowerCase().slice(1);
    if (!(AUDIO_EXTENSIONS as readonly string[]).includes(ext) && !file.mimetype.startsWith('audio/')) {
      file.file.resume();
      throw new UserError('Only audio files can be uploaded.');
    }
    const dest = join(config.uploadsDir, `${randomUUID()}.${ext || 'audio'}`);
    try {
      await pipeline(file.file, createWriteStream(dest));
    } catch (err) {
      // The upload broke off (the phone left the Wi-Fi, say): nothing will ever use what arrived.
      await rm(dest, { force: true });
      throw err;
    }
    if (file.file.truncated) {
      await rm(dest, { force: true });
      throw new UserError(`File is too large (max ${Math.round(maxBytes / 1e6)} MB).`);
    }
    const item = await party.queue.addUpload(user, dest, file.filename);
    return { itemId: item.id, duplicate: false, title: item.title };
  });

  app.post('/api/queue/:id/vote', async (req) => {
    const user = requireUser(req, party);
    const { id } = idParam.parse(req.params);
    const { vote } = voteSchema.parse(req.body);
    party.queue.vote(user, id, vote);
    return { ok: true };
  });

  app.delete('/api/queue/:id', async (req) => {
    const user = requireUser(req, party);
    const { id } = idParam.parse(req.params);
    await party.removeItem(user, id);
    return { ok: true };
  });

  // Songs that are done ("Played earlier").
  app.post('/api/history/:id/add', async (req) => {
    const user = requireUser(req, party);
    const { id } = idParam.parse(req.params);
    const { item, duplicate, voted } = await party.queue.addAgain(user, id, { overInternet: isRelayed(req) });
    return { itemId: item.id, duplicate, voted, title: item.title };
  });

  app.delete('/api/history/:id', async (req) => {
    const user = requireUser(req, party);
    const { id } = idParam.parse(req.params);
    await party.removeFromHistory(user, id);
    return { ok: true };
  });

  app.post('/api/skip', async (req) => {
    const user = requireUser(req, party);
    const { vote } = voteSchema.parse(req.body);
    await party.skipVote(user, vote);
    return { ok: true };
  });

  // Public: the join QR code, only for this server's own guest addresses (and the relay's).
  app.get('/api/display/qr.svg', async (req, reply) => {
    const { url } = z.object({ url: z.string().optional() }).parse(req.query);
    const urls = party.guestUrls();
    const relayUrl = party.relayJoin()?.joinUrl;
    const target = url && (urls.includes(url) || url === relayUrl) ? url : urls[0]!;
    const svg = await QRCode.toString(target, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return reply.type('image/svg+xml').header('cache-control', 'no-cache').send(svg);
  });

  // Public, like the party screen that shows it (anyone who can load it is already on the Wi-Fi).
  app.get('/api/display/wifi-qr.svg', async (_req, reply) => {
    const text = wifiQrText(party.settings());
    if (!text) return reply.status(404).send({ error: 'No Wi-Fi details have been entered.' });
    const svg = await QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return reply.type('image/svg+xml').header('cache-control', 'no-cache').send(svg);
  });

  app.get('/art/:file', async (req, reply) => {
    const { file } = z.object({ file: z.string().regex(/^[\w.-]+\.(jpg|png|webp)$/) }).parse(req.params);
    return reply.header('cache-control', 'public, max-age=86400').sendFile(file, config.mediaDir);
  });

  // ---------- host API (laptop only) ----------

  app.register(async (host) => {
    host.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
      if (!isHostRequest(req)) return reply.status(403).send({ error: 'Host controls are only available on the laptop.' });
    });

    host.post('/api/host/pause', async () => {
      await party.playback.pause();
      return { ok: true };
    });
    host.post('/api/host/play', async () => {
      await party.playback.resume();
      return { ok: true };
    });
    host.post('/api/host/skip', async () => {
      await party.playback.skip();
      return { ok: true };
    });
    // Guests typed too many wrong passwords and the relay paused password logins: the host lifts it.
    host.post('/api/host/relay/unlock', async () => {
      deps.relay.unlock();
      return { ok: true };
    });
    host.post('/api/host/volume', async (req) => {
      const { volume } = volumeSchema.parse(req.body);
      await deps.setVolume(volume);
      await deps.refreshVolume();
      return { ok: true };
    });
    host.delete('/api/host/queue/:id', async (req) => {
      const { id } = idParam.parse(req.params);
      await party.removeItem('host', id);
      return { ok: true };
    });
    host.delete('/api/host/history', async () => {
      const erased = await party.eraseHistory();
      return { erased };
    });
    host.patch('/api/host/settings', async (req) => {
      const patch = settingsSchema.partial().parse(req.body);
      const settings = party.updateSettings(patch);
      if (patch.guestPort !== undefined) await deps.guestListener.apply(settings.guestPort);
      const sourcesChanged = ['tidalEnabled', 'tidalDebugPort', 'spotifyEnabled', 'tidalClientId', 'tidalClientSecret', 'tidalCountry'] as const;
      if (sourcesChanged.some((key) => patch[key] !== undefined)) {
        void party.sources.refresh();
      }
      deps.settingsChanged(patch);
      return settings;
    });
    host.post('/api/host/users/:id/rename', async (req) => {
      const { id } = idParam.parse(req.params);
      party.renameUser(id, renameSchema.parse(req.body).nickname);
      return { ok: true };
    });
    host.post('/api/host/users/:id/role', async (req) => {
      const { id } = idParam.parse(req.params);
      party.setRole(id, roleSchema.parse(req.body).role);
      return { ok: true };
    });
    host.post('/api/host/users/:id/ban', async (req) => {
      const { id } = idParam.parse(req.params);
      party.setBanned(id, z.object({ banned: z.boolean() }).parse(req.body).banned);
      return { ok: true };
    });
    host.post('/api/host/tidal/connect', async () => {
      await deps.tidal.relaunch();
      await party.sources.refresh();
      return { ok: true };
    });
    host.post('/api/host/spotify/open', async () => {
      try {
        await deps.spotify.open();
      } catch (err) {
        throw new UserError((err as Error).message);
      } finally {
        await party.sources.refresh();
      }
      return { ok: true };
    });
    host.post('/api/host/ytdlp/update', async () => {
      const message = await deps.ytdlp.update();
      await party.sources.refresh();
      return { message };
    });
    host.post('/api/host/sources/refresh', async () => party.sources.refresh());
    host.post('/api/host/display/open', async (req) => {
      const { screenId, joinUrl } = openDisplaySchema.parse(req.body);
      const join = joinUrl && party.guestUrls().includes(joinUrl) ? joinUrl : party.guestUrls()[0]!;
      const url = `http://127.0.0.1:${config.uiPort}/display?kiosk=1&join=${encodeURIComponent(join)}`;
      try {
        await deps.kiosk.open({ url, screenId });
      } catch (err) {
        throw new UserError((err as Error).message);
      }
      return { ok: true };
    });
    host.post('/api/host/display/close', async () => {
      await deps.kiosk.close();
      return { ok: true };
    });
    host.post('/api/host/display/screens', async () => deps.kiosk.refreshScreens());
    host.get('/api/host/qr', async (req, reply) => {
      const { url } = z.object({ url: z.string().url() }).parse(req.query);
      const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
      return reply.type('image/svg+xml').send(svg);
    });
  });
}
