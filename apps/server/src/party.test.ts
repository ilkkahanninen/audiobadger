import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { openDb } from './db/db.ts';
import { Store } from './db/store.ts';
import { Party, type RelayPort } from './party.ts';
import type { PlaybackController } from './playback/controller.ts';
import type { QueueService } from './queue/queue-service.ts';
import type { SourceMonitor } from './sources.ts';

function party(relay?: RelayPort) {
  const store = new Store(openDb(':memory:'));
  store.updateSettings({ wifiName: 'Sauna', wifiPassword: 'hunter22' });
  const playback = Object.assign(new EventEmitter(), { current: null, filler: null, state: 'idle', alert: null });
  const sources = Object.assign(new EventEmitter(), { isOk: () => true, current: [] });
  const guestPort = { status: () => ({ port: 80, error: null, override: false }) };
  return new Party(
    store,
    new EventEmitter() as unknown as QueueService,
    playback as unknown as PlaybackController,
    sources as unknown as SourceMonitor,
    guestPort,
    relay,
  );
}

const connected: RelayPort = {
  status: () => ({ state: 'connected', error: null, failedLogins: 0, lockedUntil: null }),
  join: () => ({ url: 'https://party.example.com', host: 'party.example.com', password: 'ABCD', joinUrl: 'https://party.example.com/#key=k' }),
};

describe('joining over the Internet', () => {
  it('the party screen shows the relay instead of the Wi-Fi', () => {
    const p = party(connected);
    const state = p.displayState(p.buildBase());
    expect(state.wifi).toBeNull();
    expect(state.relay).toMatchObject({ host: 'party.example.com', password: 'ABCD' });
    expect(state.relay?.qrUrl).toBe(`/api/display/qr.svg?url=${encodeURIComponent('https://party.example.com/#key=k')}`);
  });

  it('the party screen shows the Wi-Fi without the relay', () => {
    const p = party();
    const state = p.displayState(p.buildBase());
    expect(state.relay).toBeNull();
    expect(state.wifi?.name).toBe('Sauna');
  });

  it('guests aren’t told the relay’s password or key', () => {
    const p = party(connected);
    const json = JSON.stringify(p.forUser(p.buildBase(), null));
    expect(json).not.toContain('ABCD');
    expect(json).not.toContain('#key=');
  });
});
