import { describe, expect, it, vi } from 'vitest';
import { Gate } from './gate.ts';
import { joinKey } from './keys.ts';

const KEY = 'test-relay-key-0123456789';

function setup() {
  let t = 1_000_000;
  const onChange = vi.fn();
  const gate = new Gate({ relayKey: KEY, now: () => t, onChange });
  gate.setPassword('ABCD');
  return { gate, onChange, advance: (ms: number) => (t += ms) };
}

describe('Gate', () => {
  it('lets the password in, whatever its case and spaces', () => {
    const { gate } = setup();
    expect(gate.login('1.2.3.4', { password: ' abcd ' })).toEqual({ ok: true });
  });

  it('lets the join key in', () => {
    const { gate } = setup();
    expect(gate.login('1.2.3.4', { key: joinKey(KEY, 'abcd') })).toEqual({ ok: true });
    expect(gate.login('1.2.3.4', { key: joinKey(KEY, 'wxyz') })).toMatchObject({ ok: false, status: 401 });
  });

  it('nobody gets in while AudioBadger is away', () => {
    const { gate } = setup();
    gate.setPassword(null);
    expect(gate.login('1.2.3.4', { password: 'abcd' })).toMatchObject({ ok: false, status: 503 });
    expect(gate.session()).toBeNull();
  });

  it('makes an address wait after 5 wrong tries, and doubles the wait', () => {
    const { gate, advance } = setup();
    for (let i = 0; i < 4; i++) expect(gate.login('1.2.3.4', { password: 'nope' })).toMatchObject({ status: 401 });
    expect(gate.login('1.2.3.4', { password: 'nope' })).toMatchObject({ status: 429, retryAfterMs: 60_000 });
    // Even the right password waits.
    expect(gate.login('1.2.3.4', { password: 'abcd' })).toMatchObject({ status: 429 });
    // Others don't.
    expect(gate.login('5.6.7.8', { password: 'abcd' })).toEqual({ ok: true });

    advance(60_001);
    expect(gate.login('1.2.3.4', { password: 'nope' })).toMatchObject({ status: 429, retryAfterMs: 120_000 });
    advance(120_001);
    expect(gate.login('1.2.3.4', { password: 'abcd' })).toEqual({ ok: true });
    // A success starts over.
    expect(gate.login('1.2.3.4', { password: 'nope' })).toMatchObject({ status: 401 });
  });

  it('counts a whole IPv6 /64 as one address', () => {
    const { gate } = setup();
    for (let i = 0; i < 5; i++) gate.login(`2001:db8:1:2::${i + 1}`, { password: 'nope' });
    expect(gate.login('2001:db8:1:2:ffff::9', { password: 'abcd' })).toMatchObject({ status: 429 });
    expect(gate.login('2001:db8:1:3::1', { password: 'abcd' })).toEqual({ ok: true });
  });

  it('pauses password logins after 20 wrong ones from anywhere, but not key logins', () => {
    const { gate, onChange, advance } = setup();
    for (let i = 0; i < 20; i++) gate.login(`10.0.0.${i}`, { password: 'nope' });
    expect(gate.failedLogins).toBe(20);
    expect(gate.lockedUntil()).not.toBeNull();
    expect(onChange).toHaveBeenCalled();
    expect(gate.login('10.0.1.1', { password: 'abcd' })).toMatchObject({ status: 429 });
    expect(gate.login('10.0.1.1', { key: joinKey(KEY, 'abcd') })).toEqual({ ok: true });

    advance(10 * 60_000 + 1);
    expect(gate.lockedUntil()).toBeNull();
    expect(gate.login('10.0.1.2', { password: 'abcd' })).toEqual({ ok: true });
  });

  it('the host can lift the pause', () => {
    const { gate } = setup();
    for (let i = 0; i < 20; i++) gate.login(`10.0.0.${i}`, { password: 'nope' });
    gate.unlock();
    expect(gate.lockedUntil()).toBeNull();
    expect(gate.login('10.0.1.1', { password: 'abcd' })).toEqual({ ok: true });
  });

  it('wrong keys make an address wait but are not counted as password guesses', () => {
    const { gate } = setup();
    for (let i = 0; i < 5; i++) gate.login('1.2.3.4', { key: 'guess' });
    expect(gate.failedLogins).toBe(0);
    expect(gate.login('1.2.3.4', { password: 'abcd' })).toMatchObject({ status: 429 });
  });

  it('a new password ends the sessions of the old one', () => {
    const { gate } = setup();
    const session = gate.session()!;
    expect(gate.isSession(session)).toBe(true);
    gate.setPassword('abcd');
    expect(gate.isSession(session)).toBe(true);
    gate.setPassword('wxyz');
    expect(gate.isSession(session)).toBe(false);
    expect(gate.isSession(undefined)).toBe(false);
  });

  it('asks for a password when there is none', () => {
    const { gate } = setup();
    expect(gate.login('1.2.3.4', { password: '  ' })).toMatchObject({ status: 400 });
    expect(gate.login('1.2.3.4', {})).toMatchObject({ status: 400 });
    expect(gate.failedLogins).toBe(0);
  });
});
