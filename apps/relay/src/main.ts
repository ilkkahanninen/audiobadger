import { createRelay } from './relay.ts';

/** The relay as a program: settings come from the environment (see README). */
const key = process.env.RELAY_KEY ?? '';
if (key.length < 16) {
  console.error('Set RELAY_KEY to a secret of at least 16 characters. AudioBadger needs the same key.');
  process.exit(1);
}
const port = intEnv('PORT', 8080);
const trustProxyHops = intEnv('TRUST_PROXY_HOPS', 1);
const cacheMb = intEnv('CACHE_MB', 32);

const relay = createRelay({
  key,
  trustProxyHops,
  cacheBytes: cacheMb * 1024 * 1024,
  log: (message) => console.log(`${new Date().toISOString()} ${message}`),
});
relay.server.listen(port, () => console.log(`AudioBadger relay listening on port ${port}`));

process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void relay.close().then(() => process.exit(0));
  });
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    console.error(`${name} must be a whole number.`);
    process.exit(1);
  }
  return n;
}
