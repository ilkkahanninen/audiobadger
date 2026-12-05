import { describe, expect, it } from 'vitest';
import { wifiQrText, wifiView } from './wifi.ts';

const wpa = { wifiName: 'Sauna', wifiPassword: 'hunter22', wifiSecurity: 'WPA' as const };

describe('wifiQrText', () => {
  it('builds a WPA network', () => {
    expect(wifiQrText(wpa)).toBe('WIFI:T:WPA;S:Sauna;P:hunter22;;');
  });

  it('builds WEP and open networks', () => {
    expect(wifiQrText({ ...wpa, wifiSecurity: 'WEP', wifiPassword: 'abcde' })).toBe('WIFI:T:WEP;S:Sauna;P:abcde;;');
    expect(wifiQrText({ ...wpa, wifiSecurity: 'nopass' })).toBe('WIFI:T:nopass;S:Sauna;;');
  });

  it('treats a network without a password as open', () => {
    expect(wifiQrText({ ...wpa, wifiPassword: '' })).toBe('WIFI:T:nopass;S:Sauna;;');
  });

  it('escapes special characters in the name and password', () => {
    expect(wifiQrText({ ...wpa, wifiName: 'Cafe; "Bar"', wifiPassword: 'a\\b:c,d;e' })).toBe(
      'WIFI:T:WPA;S:Cafe\\; \\"Bar\\";P:a\\\\b\\:c\\,d\\;e;;',
    );
  });

  it('is null without a network name', () => {
    expect(wifiQrText({ ...wpa, wifiName: '' })).toBeNull();
    expect(wifiQrText({ ...wpa, wifiName: '   ' })).toBeNull();
  });
});

describe('wifiView', () => {
  it('hides the password of open networks', () => {
    expect(wifiView({ ...wpa, wifiSecurity: 'nopass' })?.password).toBeNull();
    expect(wifiView(wpa)?.password).toBe('hunter22');
  });

  it('changes the QR code address when the details change', () => {
    const a = wifiView(wpa)!.qrUrl;
    expect(wifiView(wpa)!.qrUrl).toBe(a);
    expect(wifiView({ ...wpa, wifiPassword: 'hunter23' })!.qrUrl).not.toBe(a);
  });

  it('is null without a network name', () => {
    expect(wifiView({ ...wpa, wifiName: '' })).toBeNull();
  });
});
