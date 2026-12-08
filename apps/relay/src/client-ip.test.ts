import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { clientIp, ipKey, normalizeIp } from './client-ip.ts';

const req = (remoteAddress: string, xff?: string) =>
  ({ socket: { remoteAddress }, headers: xff === undefined ? {} : { 'x-forwarded-for': xff } }) as unknown as IncomingMessage;

describe('clientIp', () => {
  it('takes the address the trusted proxy added, not what the guest sent', () => {
    expect(clientIp(req('10.0.0.1', '6.6.6.6, 1.2.3.4'), 1)).toBe('1.2.3.4');
    expect(clientIp(req('10.0.0.1', '6.6.6.6, 1.2.3.4, 10.0.0.9'), 2)).toBe('1.2.3.4');
  });

  it('uses the connection without proxies, or when the header is missing or bad', () => {
    expect(clientIp(req('::ffff:5.5.5.5', '1.2.3.4'), 0)).toBe('5.5.5.5');
    expect(clientIp(req('5.5.5.5'), 1)).toBe('5.5.5.5');
    expect(clientIp(req('5.5.5.5', 'garbage'), 1)).toBe('5.5.5.5');
  });
});

describe('ipKey', () => {
  it('keys IPv4 by address and IPv6 by /64', () => {
    expect(ipKey('1.2.3.4')).toBe('1.2.3.4');
    expect(ipKey('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(ipKey('2001:0DB8:0001:0002:ffff:1:2:3')).toBe('2001:db8:1:2::/64');
    expect(ipKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(ipKey('::1')).toBe('0:0:0:0::/64');
  });

  it('unwraps IPv4 written as IPv6', () => {
    expect(normalizeIp('::ffff:1.2.3.4')).toBe('1.2.3.4');
    expect(normalizeIp('2001:db8::1')).toBe('2001:db8::1');
  });
});
