import { describe, expect, it } from 'vitest';
import { decodeLinkPart } from './metadata.ts';
import { isPrivateAddress } from './download.ts';

describe('isPrivateAddress', () => {
  it('finds local addresses, however they are written', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      '::',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:c0a8:101',
      '0:0:0:0:0:ffff:7f00:1',
      'fe80::1',
      'fe90::1',
      'febf::1',
      'fd12::1',
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
  });

  it('lets public addresses through', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '::ffff:8.8.8.8', '2606:4700:4700::1111']) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });
});

describe('decodeLinkPart', () => {
  it('decodes what it can and keeps a broken escape', () => {
    expect(decodeLinkPart('Mix%20100%.mp3')).toBe('Mix 100%.mp3');
    expect(decodeLinkPart('caf%C3%A9')).toBe('café');
    expect(decodeLinkPart('%E0%A4%A')).toBe('%E0%A4%A');
  });
});
