import { describe, expect, it } from 'vitest';
import { EndDetector, parseClock, type PolledState } from './end-detector.ts';

const T = 'track-1';
const st = (positionMs: number, playing = true, trackId: string | null = T, durationMs: number | null = 200_000): PolledState => ({
  trackId,
  playing,
  positionMs,
  durationMs,
});

describe('EndDetector', () => {
  it('waits until the expected track plays, then times out', () => {
    const d = new EndDetector(T, 0);
    expect(d.update(st(0, false, 'other'), 1000)).toBe('waiting');
    expect(d.update(st(0, true, 'other'), 2000)).toBe('waiting');
    expect(d.update(st(0, true, 'other'), 16_000)).toBe('start-timeout');
  });

  it('watches a track that was already playing, paused or not (after a restart)', () => {
    const d = new EndDetector(T, 0).alreadyStarted();
    expect(d.update(st(60_000, false), 20_000)).toBe('paused');
    expect(d.update(st(61_000), 21_000)).toBe('playing');
    expect(new EndDetector(T, 0).alreadyStarted().update(st(60_000, true, 'other'), 1000)).toBe('end-now');
  });

  it('plays normally', () => {
    const d = new EndDetector(T, 0);
    expect(d.update(st(0), 500)).toBe('playing');
    expect(d.update(st(60_000), 60_500)).toBe('playing');
    expect(d.hasStarted).toBe(true);
  });

  it('pauses proactively near the end', () => {
    const d = new EndDetector(T, 0);
    d.update(st(0), 0);
    expect(d.update(st(199_400), 1)).toBe('end-now');
    // Stays finished.
    expect(d.update(st(0, true, 'next'), 2)).toBe('ended');
  });

  it('end-now when the app moves on to another track (autoplay bleed)', () => {
    const d = new EndDetector(T, 0);
    d.update(st(0), 0);
    expect(d.update(st(300, true, 'autoplayed'), 2)).toBe('end-now');
  });

  it('treats a stop at the end as ended', () => {
    const d = new EndDetector(T, 0);
    d.update(st(0), 0);
    d.update(st(198_000), 1);
    expect(d.update(st(199_000, false), 2)).toBe('ended');
  });

  it('treats a reset to 0 after being near the end as ended', () => {
    const d = new EndDetector(T, 0);
    d.update(st(0), 0);
    d.update(st(197_000), 1);
    expect(d.update(st(0, false), 2)).toBe('ended');
  });

  it('detects an external pause mid-track and resume', () => {
    const d = new EndDetector(T, 0);
    d.update(st(0), 0);
    expect(d.update(st(50_000, false), 1)).toBe('paused');
    expect(d.update(st(50_000, true), 2)).toBe('playing');
  });

  it('detects repeat wrapping back to the start', () => {
    const d = new EndDetector(T, 0, { nearEndMs: 0, endedSlackMs: 1500, startTimeoutMs: 15_000 });
    d.update(st(0), 0);
    d.update(st(198_000), 1);
    expect(d.update(st(500), 2)).toBe('end-now');
  });

  it('works without a known duration until the track changes', () => {
    const d = new EndDetector(T, 0);
    d.update(st(0, true, T, null), 0);
    expect(d.update(st(500_000, true, T, null), 1)).toBe('playing');
    expect(d.update(st(0, true, 'x', null), 2)).toBe('end-now');
  });
});

describe('parseClock', () => {
  it('parses clock strings', () => {
    expect(parseClock('0:00')).toBe(0);
    expect(parseClock('5:40')).toBe(340_000);
    expect(parseClock('1:02:03')).toBe(3_723_000);
    expect(parseClock('')).toBeNull();
    expect(parseClock('abc')).toBeNull();
  });
});
