import { describe, expect, it } from 'vitest';
import {
  FRAME_BODY,
  FRAME_WS_TEXT,
  canonicalPath,
  closeReason,
  decodeFrame,
  encodeFrame,
  isBlocked,
  bodyCap,
  sendableCloseCode,
  type RoutePolicy,
} from './protocol.ts';

describe('frames', () => {
  it('round-trips kind, stream id and payload', () => {
    const payload = new TextEncoder().encode('hello');
    const frame = decodeFrame(encodeFrame(FRAME_WS_TEXT, 4_000_000_000, payload));
    expect(frame?.kind).toBe(FRAME_WS_TEXT);
    expect(frame?.id).toBe(4_000_000_000);
    expect(new TextDecoder().decode(frame!.payload)).toBe('hello');
  });

  it('reads a frame that sits inside a larger buffer', () => {
    const frame = encodeFrame(FRAME_BODY, 7, new Uint8Array([1, 2, 3]));
    const big = new Uint8Array(frame.byteLength + 10);
    big.set(frame, 10);
    const decoded = decodeFrame(big.subarray(10));
    expect(decoded?.id).toBe(7);
    expect([...decoded!.payload]).toEqual([1, 2, 3]);
  });

  it('refuses short frames and unknown kinds', () => {
    expect(decodeFrame(new Uint8Array([1, 0, 0]))).toBeNull();
    expect(decodeFrame(new Uint8Array([9, 0, 0, 0, 1]))).toBeNull();
  });
});

describe('canonicalPath', () => {
  it('passes the paths the app makes', () => {
    for (const p of ['/', '/api/state', '/assets/index-abc.js', '/api/search?q=a%20b&kind=x', '/ws', '/art/abc.jpg?v=2']) {
      expect(canonicalPath(p)).toBe(p);
    }
  });

  it('refuses paths the laptop could read differently', () => {
    for (const p of [
      '/%61pi/display/wifi-qr.svg',
      '/api/%2e%2e/host',
      '/api/../api/host/settings',
      '/./api/host',
      '//evil.example/api',
      '/api//host',
      '/api\\host',
      'http://localhost/api/host/settings',
      '*',
      '',
      '/api/state with space',
      '/api/stäte',
    ]) {
      expect(canonicalPath(p), p).toBeNull();
    }
    expect(canonicalPath(undefined)).toBeNull();
  });
});

describe('policy', () => {
  const policy: RoutePolicy = {
    blockedPrefixes: ['/api/host/', '/ws/host'],
    webSocketPaths: ['/ws'],
    bodyCaps: { default: 100, paths: { '/api/uploads': 1000 } },
  };

  it('blocks by path, not by query', () => {
    expect(isBlocked('/api/host/settings', policy)).toBe(true);
    expect(isBlocked('/ws/host?x=1', policy)).toBe(true);
    expect(isBlocked('/api/state?next=/api/host/', policy)).toBe(false);
  });

  it('picks the body cap by path', () => {
    expect(bodyCap('/api/uploads?x=1', policy)).toBe(1000);
    expect(bodyCap('/api/queue', policy)).toBe(100);
  });
});

describe('close codes', () => {
  it('drops codes that cannot be sent', () => {
    expect(sendableCloseCode(1000)).toBe(1000);
    expect(sendableCloseCode(4401)).toBe(4401);
    expect(sendableCloseCode(1005)).toBeUndefined();
    expect(sendableCloseCode(1006)).toBeUndefined();
    expect(sendableCloseCode(1015)).toBeUndefined();
    expect(sendableCloseCode(2000)).toBeUndefined();
    expect(sendableCloseCode(undefined)).toBeUndefined();
  });

  it('shortens reasons to 123 bytes without splitting characters', () => {
    const reason = closeReason('ä'.repeat(100));
    expect(new TextEncoder().encode(reason).byteLength).toBeLessThanOrEqual(123);
    expect(reason).toBe('ä'.repeat(61));
  });
});
