import { createHash } from 'node:crypto';
import type { Settings, WifiView } from '@badger/shared';

type WifiSettings = Pick<Settings, 'wifiName' | 'wifiPassword' | 'wifiSecurity'>;

/** The Wi-Fi QR format needs a backslash before \ ; , : and ". */
function escape(value: string): string {
  return value.replace(/[\\;,:"]/g, (c) => `\\${c}`);
}

function isOpen(s: WifiSettings): boolean {
  return s.wifiSecurity === 'nopass' || s.wifiPassword === '';
}

/**
 * Text of the standard Wi-Fi QR code (`WIFI:T:WPA;S:name;P:password;;`), which phone cameras
 * offer to join. Null when the host hasn't entered a network.
 */
export function wifiQrText(s: WifiSettings): string | null {
  if (!s.wifiName.trim()) return null;
  const name = escape(s.wifiName);
  if (isOpen(s)) return `WIFI:T:nopass;S:${name};;`;
  return `WIFI:T:${s.wifiSecurity};S:${name};P:${escape(s.wifiPassword)};;`;
}

/** For the host page and the party screen only: it includes the password. */
export function wifiView(s: WifiSettings): WifiView | null {
  const text = wifiQrText(s);
  if (!text) return null;
  // The version makes browsers fetch the QR code again when the details change.
  const version = createHash('sha256').update(text).digest('hex').slice(0, 12);
  return {
    name: s.wifiName,
    password: isOpen(s) ? null : s.wifiPassword,
    qrUrl: `/api/display/wifi-qr.svg?v=${version}`,
  };
}
